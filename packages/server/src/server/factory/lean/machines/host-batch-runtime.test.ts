import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import type { IssueGateInputs } from "../gate-runtime.js";
import { createLeanStateStore } from "../state.js";
import { createLocalHostBatches } from "./host-batch-runtime.js";
import { loadNativeHeavySlot } from "./native-heavy-slot.js";
import { createDockerGateBoundary } from "../gate-command-runner.js";

const head = "a".repeat(40);
const configCommit = "b".repeat(40);
const primary = "primary/project";
const repository = "owner/repo";
const now = new Date("2026-11-27T20:00:00Z");
const directories: string[] = [];

afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture(nativeReserve?: Parameters<typeof createLocalHostBatches>[0]["tryReserveLocal"]) {
  const directory = mkdtempSync(join(tmpdir(), "vorteo-host-batches-"));
  directories.push(directory);
  const state = createLeanStateStore(directory);
  const input: IssueGateInputs = {
    issue: 3,
    repository,
    head,
    configCommit,
    commands: [],
    hostedChecks: "passing",
    trusted: true,
    protectedPaths: [],
  };
  const recipe = {
    heavyGateBatches: {
      linux: {
        machine: "old-secondary/project",
        commands: [{ argv: ["npm", "test"], where: "container" }],
      },
      integration: { commands: [{ argv: ["npm", "run", "integration"], where: "container" }] },
    },
  };
  const readConfig = vi.fn<() => Promise<unknown>>(async () => recipe);
  const holdsPrimary = vi.fn(async () => true);
  const reserve = vi.fn<
    NonNullable<Parameters<typeof createLocalHostBatches>[0]["tryReserveLocal"]>
  >(nativeReserve ?? (async () => () => {}));
  const execute = vi.fn<Parameters<typeof createLocalHostBatches>[0]["execute"]>(
    async (target, command, authorizeLaunch) => {
      if (!(await authorizeLaunch())) return null;
      return {
        head: target.head,
        tree: "c".repeat(40),
        machine: primary,
        where: command.where,
        exitCode: 0,
        outputMatched: true,
        startedAt: now.toISOString(),
        finishedAt: now.toISOString(),
      };
    },
  );
  const runtime = () =>
    createLocalHostBatches({
      projectId: "project",
      repository,
      primary,
      now: () => now,
      state,
      readInputs: async () => input,
      readConfig,
      holdsPrimary,
      execute,
      tryReserveLocal: reserve,
    });
  return { runtime, input, execute, readConfig, holdsPrimary, reserve };
}

it("runs all pinned heavy batches on the primary and reuses exact durable receipts", async () => {
  const f = fixture();
  expect(await f.runtime().readyForAcceptance(3, head)).toBe(true);
  expect(
    f.execute.mock.calls.map(([target, command]) => [target.head, target.primary, command.argv]),
  ).toEqual([
    [head, primary, ["npm", "test"]],
    [head, primary, ["npm", "run", "integration"]],
  ]);
  expect(await f.runtime().readyForAcceptance(3, head)).toBe(true);
  expect(await f.runtime().reconcileSecondary()).toBe(false);
  expect(f.execute).toHaveBeenCalledTimes(2);
  expect(f.reserve).toHaveBeenCalledTimes(1);
});

it("fails closed if the commit, authority, recipe or trusted executor cannot be verified", async () => {
  const f = fixture();
  expect(await f.runtime().readyForAcceptance(3, "d".repeat(40))).toBe(false);
  f.holdsPrimary.mockResolvedValueOnce(false);
  expect(await f.runtime().readyForAcceptance(3, head)).toBe(false);
  f.readConfig.mockResolvedValueOnce({ heavyGateBatches: { invalid: { commands: [] } } });
  expect(await f.runtime().readyForAcceptance(3, head)).toBe(false);
  expect(f.execute).not.toHaveBeenCalled();
  f.reserve.mockResolvedValueOnce(null);
  expect(await f.runtime().readyForAcceptance(3, head)).toBe(false);
  expect(f.execute).not.toHaveBeenCalled();
  f.execute.mockResolvedValueOnce(null);
  expect(await f.runtime().readyForAcceptance(3, head)).toBe(false);
  f.readConfig.mockResolvedValueOnce({});
  expect(await f.runtime().readyForAcceptance(3, head)).toBe(true);
});

// Real native slots read POSIX process and boot identity.
const test = it.skipIf(process.platform === "win32");

test("runs single Host heavy gates through the same atomic slot that ordinary jobs use", async () => {
  const queueUrl = new URL("../../../../../../../scripts/heavy-job.mjs", import.meta.url);
  const queue: {
    acquireSlot(dir: string): (() => void) | null;
    tryReserveHeavyJob(options: {
      dir: string;
      gateMarker: string;
      memory(): Promise<{
        pressureLevel: number;
        freePercent: number;
        swapoutBytesPerSecond: number;
      }>;
    }): Promise<(() => void) | null>;
  } = await import(queueUrl.href);
  const dir = mkdtempSync(join(tmpdir(), "vorteo-native-gate-slot-"));
  directories.push(dir);
  const f = fixture(() =>
    queue.tryReserveHeavyJob({
      dir,
      gateMarker: join(dir, "gate-marker"),
      memory: async () => ({ pressureLevel: 1, freePercent: 50, swapoutBytesPerSecond: 0 }),
    }),
  );
  const ordinary = queue.acquireSlot(dir);
  if (!ordinary) throw new Error("Could not reserve the ordinary fixture job.");
  try {
    expect(await f.runtime().readyForAcceptance(3, head)).toBe(false);
    expect(f.execute).not.toHaveBeenCalled();
  } finally {
    ordinary();
  }
  expect(await f.runtime().readyForAcceptance(3, head)).toBe(true);
  expect(f.execute).toHaveBeenCalledTimes(2);
  const next = queue.acquireSlot(dir);
  expect(next).not.toBeNull();
  next?.();
});

test("binds the native Host gate to an immutable container and releases after verified removal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vorteo-native-heavy-executor-"));
  directories.push(dir);
  const state = join(dir, "engine.json");
  const log = join(dir, "engine.log");
  const binary = join(dir, "fake-docker");
  const queue = join(dir, "fixture-queue.mjs");
  const queueDir = join(dir, "heavy-jobs");
  const id = "a".repeat(64);
  const queueUrl = new URL("../../../../../../../scripts/heavy-job.mjs", import.meta.url);
  writeFileSync(
    queue,
    `
    import * as queue from ${JSON.stringify(queueUrl.href)};
    const dir = ${JSON.stringify(queueDir)};
    export const tryReserveHeavyJob = () => queue.tryReserveHeavyJob({
      dir, gateMarker: dir + "/builds-gate", memory: async () => ({ freePercent: 50 }),
    });
    export const recoverNativeHeavyJob = (inspect) => queue.recoverNativeHeavyJob(inspect, dir);
  `,
  );
  writeFileSync(
    binary,
    `#!${process.execPath}
const fs = require("node:fs");
const statePath = ${JSON.stringify(state)};
const log = ${JSON.stringify(log)};
const id = ${JSON.stringify(id)};
const [action, ...args] = process.argv.slice(4);
fs.appendFileSync(log, JSON.stringify([action, ...args]) + "\\n");
const current = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath)) : null;
switch (action) {
  case "info": console.log("fixture-engine"); break;
  case "create":
    fs.writeFileSync(statePath, JSON.stringify({ name: args[args.indexOf("--name") + 1] }));
    console.log(id);
    break;
  case "ps": if (current) console.log(id + " " + current.name); break;
  case "start":
    if (args.at(-1) !== id || !fs.existsSync(${JSON.stringify(join(queueDir, ".factory-heavy-run"))}))
      process.exit(3);
    break;
  case "inspect": console.log(JSON.stringify({ Status: "exited", OOMKilled: false,
    Error: "", ExitCode: 0, StartedAt: "2026-11-28T00:00:00Z" })); break;
  case "rm": if (args.at(-1) === id) fs.rmSync(statePath, { force: true }); break;
}
`,
    { mode: 0o700 },
  );
  const docker = {
    dockerBinary: binary,
    socket: join(dir, "engine.sock"),
    image: "sha256:" + "b".repeat(64),
    uid: 1000,
    gid: 1000,
  };
  const slot = await loadNativeHeavySlot(pathToFileURL(queue), docker);
  const boundary = createDockerGateBoundary({ ...docker, machine: primary, ...slot });
  const release = await slot.tryReserveLocal();
  if (!release) throw new Error("The native fixture could not reserve a gate.");
  try {
    expect(
      await boundary.run({ cwd: dir, argv: ["fake"], authorizeLaunch: async () => true }),
    ).toEqual({ exitCode: 0, stdout: "" });
  } finally {
    await release();
  }
  expect(readFileSync(log, "utf8")).toContain(JSON.stringify(["rm", "--force", "--volumes", id]));
  const next = await slot.tryReserveLocal();
  expect(next).not.toBeNull();
  await next?.();
  const name = "vorteo-factory-gate-00000000-0000-4000-8000-000000000000";
  execFileSync(process.execPath, [
    "--input-type=module",
    "--eval",
    `
    import { tryReserveHeavyJob } from ${JSON.stringify(pathToFileURL(queue).href)};
    const held = await tryReserveHeavyJob();
    if (!held?.bind(${JSON.stringify({ container: id, engine: "fixture-engine", name })}))
      process.exit(2);
    process.exit(0);
  `,
  ]);
  const restarted = await loadNativeHeavySlot(pathToFileURL(queue), docker);
  writeFileSync(state, JSON.stringify({ name: "wrong-run" }));
  expect(await restarted.tryReserveLocal()).toBeNull();
  expect(JSON.parse(readFileSync(state, "utf8"))).toEqual({ name: "wrong-run" });
  writeFileSync(state, JSON.stringify({ name }));
  await restarted.recover();
  const recovered = await restarted.tryReserveLocal();
  expect(recovered).not.toBeNull();
  await recovered?.();
}, 20_000);
