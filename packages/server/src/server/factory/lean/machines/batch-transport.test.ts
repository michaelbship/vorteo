import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FactoryGitHub } from "../../project/claims.js";
import { createLeanStateStore } from "../state.js";
import {
  createMachineBatchTransport,
  type MachineBatchTransportOptions,
} from "./batch-transport.js";
import { createMachineBatchRuntime, type MachineBatchRuntimeOptions } from "./batch-runtime.js";
import { createGitClaimStore } from "./claim-git.js";
import { readPinnedFactoryConfig } from "./pinned-factory-config.js";
import type { HeavyGateBatch } from "./signed-gates.js";

const repository = "owner/repo";
const primary = "host_a/project";
const secondary = "host_b/project";
const target = {
  repository,
  primary,
  issue: 7,
  head: "a".repeat(40),
  configCommit: "b".repeat(40),
};
const batch: HeavyGateBatch = {
  batchId: "heavy-1",
  target,
  machine: secondary,
  commands: [{ argv: ["npm", "test"], where: "container" }],
};

function configFixture(
  primaryKey: string,
  secondaryKey: string,
  includeBatch = true,
  placement = "dev",
  signedHeavyGates = false,
) {
  const config = {
    schema: "vorteo-factory",
    version: 1,
    mode: "lean",
    runners: { placement, ...(signedHeavyGates ? { signedHeavyGates } : {}) },
    order: [primary],
    machines: {
      [primary]: { publicKey: primaryKey },
      [secondary]: { publicKey: secondaryKey },
    },
    issueGates: [{ argv: ["npm", "run", "cheap"], where: "container" }],
    ...(includeBatch && {
      heavyGateBatches: { [batch.batchId]: { machine: secondary, commands: batch.commands } },
    }),
  };
  const content = Buffer.from(JSON.stringify(config));
  const root = "c".repeat(40);
  const directory = "d".repeat(40);
  const blob = createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
  const replies = new Map<string, unknown>([
    [`commits/${target.configCommit}`, { sha: target.configCommit, tree: { sha: root } }],
    [
      `trees/${root}`,
      {
        sha: root,
        truncated: false,
        tree: [{ path: ".github", mode: "040000", type: "tree", sha: directory }],
      },
    ],
    [
      `trees/${directory}`,
      {
        sha: directory,
        truncated: false,
        tree: [{ path: "vorteo-factory.json", mode: "100644", type: "blob", sha: blob }],
      },
    ],
    [`blobs/${blob}`, { sha: blob, encoding: "base64", content: content.toString("base64") }],
  ]);
  const github: FactoryGitHub = {
    async rest(_method, route) {
      const value = replies.get(route.replace(`repos/${repository}/git/`, ""));
      return value === undefined ? { status: 404, body: null } : { status: 200, body: value };
    },
  };
  return { config, github, replies, directory, blob };
}

describe("GitHub machine batch transport", () => {
  // Signing loads a native Host key with POSIX ownership and permission checks.
  const test = it.skipIf(process.platform === "win32");
  let home: string;
  beforeEach(async () => {
    vi.stubEnv("PASEO_NETWORK_MODE", undefined);
    home = await mkdtemp(join(await realpath(tmpdir()), "vorteo-batch-transport-"));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  async function fixture(includeBatch = true, placement = "dev", signed = false) {
    let clock = Date.parse("2026-11-27T20:00:00Z");
    let head = target.head;
    const primaryKeys = generateKeyPairSync("ed25519");
    const secondaryKeys = generateKeyPairSync("ed25519");
    const keyPath = join(home, "primary.pem");
    const secondaryHome = join(home, "secondary");
    await mkdir(secondaryHome, { mode: 0o700 });
    const secondaryPath = join(secondaryHome, "machine.pem");
    if (placement === "dev" || signed)
      await Promise.all([
        writeFile(keyPath, primaryKeys.privateKey.export({ type: "pkcs8", format: "pem" }), {
          mode: 0o600,
        }),
        writeFile(
          secondaryPath,
          secondaryKeys.privateKey.export({ type: "pkcs8", format: "pem" }),
          {
            mode: 0o600,
          },
        ),
      ]);
    const { github, replies } = configFixture(
      primaryKeys.publicKey.export({ type: "spki", format: "pem" }).toString(),
      secondaryKeys.publicKey.export({ type: "spki", format: "pem" }).toString(),
      includeBatch,
      placement,
      signed,
    );
    const remote = join(home, "remote.git");
    const cwd = join(home, "local.git");
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    execFileSync("git", ["init", "--quiet", "--bare", cwd]);
    execFileSync("git", ["-C", cwd, "remote", "add", "origin", remote]);
    const chargePrimary = vi.fn(async () => {});
    const chargeSecondary = vi.fn(async () => {});
    const reserveDestination = vi.fn(async () => () => {});
    let configCommit = target.configCommit;
    const git = { cwd, localRemote: remote, chargeMutation: chargePrimary };
    const execute = vi.fn<MachineBatchTransportOptions["execute"]>(
      async (challenge, command, authorize) => {
        if (!(await authorize())) return null;
        const startedAt = new Date(clock++).toISOString();
        return {
          head: challenge.target.head,
          machine: challenge.machine,
          where: command.where,
          tree: "e".repeat(40),
          exitCode: 0,
          outputMatched: true,
          startedAt,
          finishedAt: new Date(clock).toISOString(),
        };
      },
    );
    const common: Omit<MachineBatchTransportOptions, "keyPath" | "projectId" | "here" | "state"> = {
      github,
      git,
      repository,
      now: () => clock,
      environment: "host",
      readInputs: async () => ({
        ...target,
        head,
        configCommit,
        trusted: true,
        protectedPaths: [],
        hostedChecks: "passing",
      }),
      authorizeBatch: async () => true,
      execute,
      ...(signed
        ? { requireReservation: true, authorizeKey: async () => true, reserveDestination }
        : {}),
    };
    const primaryHost = () =>
      createMachineBatchTransport({
        ...common,
        state: createLeanStateStore(home),
        here: primary,
        projectId: "primary",
        keyPath,
      });
    const secondaryHost = () =>
      createMachineBatchTransport({
        ...common,
        git: { ...git, chargeMutation: chargeSecondary },
        state: createLeanStateStore(secondaryHome),
        here: secondary,
        projectId: "secondary",
        keyPath: secondaryPath,
      });
    return {
      runtime: (runtimeKeyPath = keyPath, overrides: Partial<MachineBatchRuntimeOptions> = {}) =>
        createMachineBatchRuntime({
          ...common,
          now: () => new Date(clock),
          state: createLeanStateStore(home),
          projectId: "primary",
          paseoHome: home,
          here: primary,
          primary,
          keyPath: runtimeKeyPath,
          isActive: async () => true,
          lifetimeMs: 60_000,
          capacity: {
            available: async () => true,
            tryReserveLocal: async () => null,
          },
          ...overrides,
        }),
      secondaryPath,
      secondaryHome,
      cwd,
      primaryHost: await primaryHost(),
      secondaryHost: await secondaryHost(),
      restartPrimary: primaryHost,
      restartSecondary: secondaryHost,
      refs: createGitClaimStore({ ...git, repository, namespace: "gate-batches" }),
      claimRefs: createGitClaimStore({ ...git, repository }),
      remote,
      execute,
      chargePrimary,
      chargeSecondary,
      reserveDestination,
      setHead: (next: string) => {
        head = next;
      },
      setConfig: (next: string) => {
        replies.set(`commits/${next}`, { sha: next, tree: { sha: "c".repeat(40) } });
        configCommit = next;
      },
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }

  it("leaves Host placement key files and remote batch refs untouched", async () => {
    const f = await fixture(true, "host");
    expect(
      await f.primaryHost.requestConfigured(target.issue, target.head, batch.batchId, 60_000),
    ).toBeNull();
    expect(await f.primaryHost.acceptConfigured(target.issue, target.head, batch.batchId)).toBe(
      false,
    );
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.chargePrimary).not.toHaveBeenCalled();
  });

  test("publishes and consumes authenticated evidence exactly once without creating a PR or claim ref", async () => {
    const f = await fixture();
    const [request, duplicate] = await Promise.all([
      f.primaryHost.requestConfigured(7, target.head, batch.batchId, 60_000),
      f.primaryHost.request(batch, 60_000),
    ]);
    expect(request).toBeTruthy();
    expect(duplicate).toEqual(request);
    expect(await f.secondaryHost.respond(7)).toBe(true);
    expect(await f.claimRefs.read(7)).toBeNull();
    expect(
      execFileSync("git", ["-C", f.remote, "for-each-ref", "--format=%(refname)"], {
        encoding: "utf8",
      }).trim(),
    ).toBe("refs/vorteo/gate-batches/7");
    const record = vi.fn();
    expect(await f.primaryHost.acceptConfigured(7, target.head, batch.batchId, record)).toBe(true);
    expect(record).toHaveBeenCalledWith(expect.any(Object), [
      expect.objectContaining({ head: target.head, machine: secondary, exitCode: 0 }),
    ]);
    expect(await (await f.restartPrimary()).accept(batch, record)).toBe(false);
    expect(record).toHaveBeenCalledTimes(1);
    expect(f.chargePrimary).toHaveBeenCalledTimes(1);
    expect(f.chargeSecondary).toHaveBeenCalledTimes(1);
  }, 20_000);

  test("uses durable accepted evidence without publishing another challenge after restart and expiry", async () => {
    const f = await fixture();
    expect(await f.runtime().readyForAcceptance(7, target.head)).toBe(false);
    expect(await f.secondaryHost.respond(7)).toBe(true);
    expect(await f.runtime().readyForAcceptance(7, target.head)).toBe(true);
    f.advance(60_000);
    expect(await f.runtime().readyForAcceptance(7, target.head)).toBe(true);
    expect(f.chargePrimary).toHaveBeenCalledTimes(1);
  }, 20_000);

  it("allows ordinary gate acceptance without opening a transport when no batch is configured", async () => {
    const f = await fixture(false);
    expect(await f.runtime(join(home, "missing.pem")).readyForAcceptance(7, target.head)).toBe(
      true,
    );
    expect(f.chargePrimary).not.toHaveBeenCalled();
  }, 20_000);

  test("dispatches from a busy primary to a free enrolled secondary and rejects stale evidence", async () => {
    const f = await fixture(true, "host", true);
    const queueUrl = new URL("../../../../../../../scripts/heavy-job.mjs", import.meta.url);
    const queue: {
      tryReserveHeavyJob(options: {
        dir: string;
        gateMarker: string;
        memory(): Promise<{ freePercent: number }>;
      }): Promise<(() => void) | null>;
    } = await import(queueUrl.href);
    const tree = execFileSync("git", ["-C", f.cwd, "mktree"], {
      input: "",
      encoding: "utf8",
    }).trim();
    function commit(message: string) {
      return execFileSync(
        "git",
        [
          "-C",
          f.cwd,
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "commit-tree",
          tree,
          "-m",
          message,
        ],
        { encoding: "utf8" },
      ).trim();
    }
    const head = commit("original");
    f.setHead(head);
    const occupied = new Set([primary, secondary]);
    let active = true;
    let custody = true;
    function runtime(machine: string, projectId: string, keyPath?: string) {
      const machineHome = machine === primary ? home : f.secondaryHome;
      const run = vi.fn(async ({ authorizeLaunch }: { authorizeLaunch(): Promise<boolean> }) => {
        if (!(await authorizeLaunch())) return null;
        if (machine === secondary) {
          expect(occupied.has(secondary)).toBe(true);
          const ref = await f.refs.read(7);
          expect(JSON.parse(ref?.body ?? "null")).toMatchObject({
            reservation: { acceptedAt: expect.any(Number), signature: expect.any(String) },
            receipt: null,
          });
        }
        return { exitCode: 0, stdout: "" };
      });
      const gate = f.runtime(keyPath, {
        here: machine,
        git: {
          cwd: f.cwd,
          localRemote: f.remote,
          chargeMutation: machine === primary ? f.chargePrimary : f.chargeSecondary,
        },
        requireReservation: true,
        authorizeKey: async () => custody,
        projectId,
        paseoHome: machineHome,
        state: createLeanStateStore(machineHome),
        isActive: async () => active,
        capacity: {
          async tryReserveLocal() {
            if (occupied.has(machine)) return null;
            occupied.add(machine);
            const dir = join(machineHome, "heavy-jobs");
            const release = await queue.tryReserveHeavyJob({
              dir,
              gateMarker: join(dir, "builds-gate"),
              memory: async () => ({ freePercent: 50 }),
            });
            if (!release) {
              occupied.delete(machine);
              return null;
            }
            return () => {
              release();
              occupied.delete(machine);
            };
          },
        },
        execution: {
          checkoutRoot: join(machineHome, "checkouts"),
          source: async (gateTarget) => ({
            gitDirectory: f.cwd,
            head: gateTarget.head,
            repository,
          }),
          boundaries: { container: { machine, where: "container", run } },
        },
      });
      return { gate, run };
    }
    const owner = runtime(primary, "primary");
    const worker = runtime(secondary, "secondary", f.secondaryPath);
    expect(await f.runtime(undefined, { capacity: undefined }).readyForAcceptance(7, head)).toBe(
      false,
    );
    expect(await owner.gate.readyForAcceptance(7, head)).toBe(false);
    const offer = await f.refs.read(7);
    expect(offer).not.toBeNull();
    expect(JSON.parse(offer?.body ?? "null")).not.toHaveProperty("reservation");
    expect(await worker.gate.reconcileSecondary(7)).toBe(false);
    expect(worker.run).not.toHaveBeenCalled();
    expect(f.chargeSecondary).not.toHaveBeenCalled();
    expect(await owner.gate.readyForAcceptance(7, head)).toBe(false);
    expect(f.chargePrimary).toHaveBeenCalledTimes(1);
    expect(await f.refs.read(7)).toEqual(offer);
    occupied.delete(secondary);
    active = false;
    expect(await worker.gate.reconcileSecondary(7)).toBe(false);
    expect(worker.run).not.toHaveBeenCalled();
    active = true;
    custody = false;
    expect(await worker.gate.reconcileSecondary(7)).toBe(false);
    expect(worker.run).not.toHaveBeenCalled();
    custody = true;
    f.chargeSecondary.mockImplementationOnce(async () => {
      active = false;
    });
    expect(await worker.gate.reconcileSecondary(7)).toBe(false);
    expect(worker.run).not.toHaveBeenCalled();
    active = true;
    const responses = await Promise.all([
      worker.gate.reconcileSecondary(7),
      worker.gate.reconcileSecondary(7),
    ]);
    expect(responses).toContain(true);
    expect(worker.run).toHaveBeenCalledTimes(1);
    expect(owner.run).not.toHaveBeenCalled();

    const completed = await f.refs.read(7);
    if (!completed) throw new Error("The destination receipt was not published.");
    const expiredReservation = JSON.parse(completed.body);
    expiredReservation.reservation.acceptedAt = 0;
    expect(
      await f.refs.compareAndSwap(7, completed.revision, JSON.stringify(expiredReservation)),
    ).toBe(true);
    expect(await owner.gate.readyForAcceptance(7, head)).toBe(false);

    const next = commit("moved");
    f.setHead(next);
    expect(await owner.gate.readyForAcceptance(7, head)).toBe(false);
    expect(await owner.gate.readyForAcceptance(7, next)).toBe(false);
    expect(owner.run).not.toHaveBeenCalled();
    f.setConfig("f".repeat(40));
    expect(await worker.gate.reconcileSecondary(7)).toBe(false);
    expect(worker.run).toHaveBeenCalledTimes(1);
    expect(await owner.gate.readyForAcceptance(7, next)).toBe(false);
    expect(await worker.gate.reconcileSecondary(7)).toBe(true);
    expect(await owner.gate.readyForAcceptance(7, next)).toBe(true);
    expect(worker.run).toHaveBeenCalledTimes(2);

    const local = commit("local");
    f.setHead(local);
    occupied.delete(primary);
    const previousRef = await f.refs.read(7);
    expect(await owner.gate.readyForAcceptance(7, local)).toBe(true);
    expect(owner.run).toHaveBeenCalledTimes(1);
    expect(await f.refs.read(7)).toEqual(previousRef);
  }, 20_000);

  test("rejects a tampered challenge and retries a budget-denied response without executing twice", async () => {
    const f = await fixture();
    await f.primaryHost.request(batch, 60_000);
    const original = await f.refs.read(7);
    if (!original) throw new Error("Missing request.");
    await f.refs.compareAndSwap(7, original.revision, original.body.replace("heavy-1", "heavy-2"));
    expect(await f.secondaryHost.respond(7)).toBe(false);
    expect(f.execute).not.toHaveBeenCalled();

    const altered = await f.refs.read(7);
    if (!altered) throw new Error("Missing altered request.");
    await f.refs.compareAndSwap(7, altered.revision, original.body);
    f.chargeSecondary.mockRejectedValueOnce(new Error("mutation budget exhausted"));
    await expect(f.secondaryHost.respond(7)).rejects.toThrow("mutation budget exhausted");
    expect(await (await f.restartSecondary()).respond(7)).toBe(true);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(await f.primaryHost.accept(batch)).toBe(true);
  }, 20_000);

  test("rejects expired challenges and a response for a moved PR head", async () => {
    const f = await fixture();
    expect(
      await f.primaryHost.request(
        { ...batch, commands: [{ argv: ["npm", "run", "cheap"], where: "container" }] },
        1000,
      ),
    ).toBeNull();
    await f.primaryHost.request(batch, 1_000);
    f.advance(1_000);
    expect(await f.secondaryHost.respond(7)).toBe(false);
    expect(f.execute).not.toHaveBeenCalled();
    await f.primaryHost.request(batch, 60_000);
    expect(await f.secondaryHost.respond(7)).toBe(true);
    const previous = await f.refs.read(7);
    if (!previous) throw new Error("Missing previous response.");
    const newHead = "f".repeat(40);
    f.setHead(newHead);
    expect(await f.primaryHost.accept(batch)).toBe(false);
    expect(await f.primaryHost.requestConfigured(7, newHead, batch.batchId, 60_000)).toBeTruthy();
    const latest = await f.refs.read(7);
    if (!latest) throw new Error("Missing newest challenge.");
    await f.refs.compareAndSwap(7, latest.revision, previous.body);
    f.setHead(target.head);
    expect(await (await f.restartPrimary()).accept(batch)).toBe(false);
  }, 20_000);

  test("retries a pre-launch refusal but preserves a reservation after possible execution", async () => {
    const f = await fixture();
    await f.primaryHost.request(batch, 60_000);
    f.execute.mockResolvedValueOnce(null);
    expect(await f.secondaryHost.respond(7)).toBe(false);
    f.execute.mockImplementationOnce(async (_challenge, _command, authorize) => {
      expect(await authorize()).toBe(true);
      return null;
    });
    expect(await (await f.restartSecondary()).respond(7)).toBe(false);
    await expect((await f.restartSecondary()).respond(7)).rejects.toThrow(
      "may already have started",
    );
    expect(f.execute).toHaveBeenCalledTimes(2);
  }, 20_000);

  test("leaves an interrupted signed reservation intact across repeated polls and restarts", async () => {
    const f = await fixture(true, "host", true);
    const lifetime = 60_000;
    expect(await f.primaryHost.request(batch, lifetime)).not.toBeNull();
    f.execute.mockImplementationOnce(async (_challenge, _command, authorize) => {
      expect(await authorize()).toBe(true);
      return null;
    });
    expect(await f.secondaryHost.respond(7)).toBe(false);
    const reserved = await f.refs.read(7);
    expect(JSON.parse(reserved?.body ?? "null")).toMatchObject({
      reservation: { acceptedAt: expect.any(Number), signature: expect.any(String) },
      receipt: null,
    });
    expect(f.reserveDestination).toHaveBeenCalledTimes(1);
    expect(f.chargeSecondary).toHaveBeenCalledTimes(1);

    f.advance(1);
    const restarted = await f.restartSecondary();
    expect(await restarted.respond(7)).toBe(false);
    expect(await restarted.respond(7)).toBe(false);
    expect(await (await f.restartSecondary()).respond(7)).toBe(false);
    expect(await f.refs.read(7)).toEqual(reserved);
    expect(f.reserveDestination).toHaveBeenCalledTimes(1);
    expect(f.chargeSecondary).toHaveBeenCalledTimes(1);
    expect(f.execute).toHaveBeenCalledTimes(1);

    f.advance(lifetime);
    expect(await f.primaryHost.request(batch, lifetime)).not.toBeNull();
    expect(await restarted.respond(7)).toBe(true);
    expect(await f.primaryHost.accept(batch)).toBe(true);
    expect(f.execute).toHaveBeenCalledTimes(2);
  }, 20_000);

  test("republishes an exact saved signed receipt after restart without reserving another slot", async () => {
    const f = await fixture(true, "host", true);
    expect(await f.primaryHost.request(batch, 60_000)).not.toBeNull();
    f.chargeSecondary
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("receipt write budget exhausted"));
    await expect(f.secondaryHost.respond(7)).rejects.toThrow("receipt write budget exhausted");
    const reserved = await f.refs.read(7);
    expect(reserved).not.toBeNull();
    const before = JSON.parse(reserved?.body ?? "null");
    expect(before).toMatchObject({
      reservation: { acceptedAt: expect.any(Number), signature: expect.any(String) },
      receipt: null,
    });
    expect(await (await f.restartSecondary()).respond(7)).toBe(true);
    const completed = JSON.parse((await f.refs.read(7))?.body ?? "null");
    expect(completed).toMatchObject({ request: before.request, reservation: before.reservation });
    expect(f.reserveDestination).toHaveBeenCalledTimes(1);
    expect(f.chargeSecondary).toHaveBeenCalledTimes(3);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(await f.primaryHost.accept(batch)).toBe(true);
    expect(await f.primaryHost.accept(batch)).toBe(false);
  }, 20_000);
});

it("reads the exact Git blob and refuses symlink or substituted configuration", async () => {
  const { github, config, directory, blob, replies } = configFixture(
    "primary-pem",
    "secondary-pem",
  );
  expect(await readPinnedFactoryConfig(github, repository, target.configCommit)).toEqual(config);
  replies.set(`blobs/${blob}`, {
    sha: blob,
    encoding: "base64",
    content: Buffer.from("{}").toString("base64"),
  });
  await expect(readPinnedFactoryConfig(github, repository, target.configCommit)).rejects.toThrow(
    "wrong Factory config bytes",
  );
  replies.set(`trees/${directory}`, {
    sha: directory,
    truncated: false,
    tree: [{ path: "vorteo-factory.json", mode: "120000", type: "blob", sha: blob }],
  });
  await expect(readPinnedFactoryConfig(github, repository, target.configCommit)).rejects.toThrow(
    "regular file",
  );
});
