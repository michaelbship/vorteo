import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { HandoffOutcome } from "./coordinator-handoff.js";
import {
  changeInstallationType,
  installationTypeFile,
  readInstallationType,
  reportedInstallationType,
  UNREADABLE_INSTALLATION_TYPE_REVISION,
} from "./installation-type.js";
import { changeLiveDevMode, readLiveDevMode } from "./live-dev/state.js";
import {
  createLabUpdateJournal,
  LabSelfUpdates,
  type LabHostRestartState,
  type LabUpdatePorts,
} from "./lab-self-update.js";
import { runLogged } from "./lab-self-update-runtime.js";
import { InstallationManagement } from "./management.js";
import { changeMaintenanceDelegation, maintenanceDelegationStatus } from "./owner-delegation.js";
import { InstallationRestarts, type RestartExecutor } from "./restarts.js";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "lab-self-update-"));
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

test("installation type defaults to Stable and an unreadable record only repairs to Stable", async () => {
  expect(await readInstallationType(directory)).toMatchObject({ type: "stable", revision: "none" });
  const lab = await changeInstallationType(directory, { expectedRevision: "none", type: "lab" });
  expect(lab.type).toBe("lab");
  await expect(
    changeInstallationType(directory, { expectedRevision: "none", type: "stable" }),
  ).rejects.toThrow(/changed elsewhere/);

  writeFileSync(installationTypeFile(directory), "{not json");
  // Never read as Lab, which would auto-approve self-updates.
  expect(await reportedInstallationType(directory)).toMatchObject({
    type: "stable",
    unreadable: true,
  });
  const unreadable = { expectedRevision: UNREADABLE_INSTALLATION_TYPE_REVISION };
  await expect(changeInstallationType(directory, { ...unreadable, type: "lab" })).rejects.toThrow(
    /unreadable/,
  );
  expect((await changeInstallationType(directory, { ...unreadable, type: "stable" })).type).toBe(
    "stable",
  );
});

test("Lab is live development: delivery mode follows the installation type", async () => {
  // A record from before the merge no longer turns live mode on by itself.
  writeFileSync(
    path.join(directory, "live-dev.json"),
    JSON.stringify({ version: 1, mode: "live", changedAt: new Date().toISOString() }),
  );
  expect((await readLiveDevMode(directory)).mode).toBe("reliable");
  await changeInstallationType(directory, { expectedRevision: "none", type: "lab" });
  const live = await readLiveDevMode(directory);
  expect(live.mode).toBe("live");
  // Older interfaces still switch through the delivery mode route, which now changes the type.
  await changeLiveDevMode(directory, { expectedRevision: live.revision, mode: "reliable" });
  expect((await readInstallationType(directory)).type).toBe("stable");
  writeFileSync(installationTypeFile(directory), "{not json");
  await expect(readLiveDevMode(directory)).rejects.toThrow(/unreadable/);
});

/** Records every effect in order. Defaults describe a healthy Lab installation. */
function fakePorts(changes: Partial<LabUpdatePorts> = {}) {
  const calls: string[] = [];
  const state = {
    blocker: null as string | null,
    buildBlocker: null as string | null,
    host: "/releases/old",
    coordinator: "/releases/old",
    restarts: [] as Array<{ id: string; state: LabHostRestartState }>,
    outcome: null as HandoffOutcome | null,
    finishBuild: null as null | ((release: string) => void),
    failBuild: null as null | ((error: Error) => void),
  };
  const ports: LabUpdatePorts = {
    now: () => new Date("2026-11-05T12:00:00Z"),
    blocker: async () => state.blocker,
    buildBlocker: async () => state.buildBlocker,
    conflict: () => null,
    inspectSource: async () => ({
      checkout: "/live/source",
      branch: "live/main",
      head: "c".repeat(40),
      dirty: [{ file: "packages/server/src/a.ts", claimedBy: "Other thread" }],
    }),
    build: (_update, signal) =>
      new Promise((resolve, reject) => {
        calls.push("build");
        state.finishBuild = resolve;
        state.failBuild = reject;
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
    hostRelease: async () => state.host,
    coordinatorRelease: async () => state.coordinator,
    runningRelease: async () => state.coordinator,
    pointHostLink: async (release) => {
      calls.push(`host-link ${release}`);
      state.host = release;
    },
    requestHostRestart: () => {
      const id = `00000000-0000-4000-8000-00000000000${state.restarts.length}`;
      state.restarts.push({ id, state: { status: "running", detail: "Waiting" } });
      calls.push("host-restart");
      return id;
    },
    hostRestart: (id) => state.restarts.find((item) => item.id === id)!.state,
    restartHostService: async () => {
      calls.push("host-service-restart");
    },
    cancelHostRestart: () => true,
    launchCoordinatorSwap: (_update, next, previous) => {
      calls.push(`swap ${previous} -> ${next}`);
    },
    coordinatorOutcome: () => state.outcome,
    coordinatorDeadlineMs: 60_000,
    prune: async () => {
      calls.push("prune");
    },
    ...changes,
  };
  return { ports, calls, state };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("Stable refuses; Lab approves, builds, restarts Host, then swaps the coordinator", async () => {
  let cleaning = false;
  const { ports, calls, state } = fakePorts({ hostReleaseCleanupRunning: () => cleaning });
  const updates = new LabSelfUpdates(createLabUpdateJournal(directory), ports);
  state.blocker = "Lab self-updates run only when the installation type is Lab.";
  await expect(updates.request({}, "host-agent")).rejects.toThrow(
    /only when the installation type is Lab/,
  );
  state.blocker = null;
  // A live checkout behind the installed build would rebuild the daemon from older code.
  state.buildBlocker = "The live checkout does not contain the installed build.";
  await expect(updates.request({}, "host-agent")).rejects.toThrow(/installed build/);
  state.buildBlocker = null;

  const requested = await updates.request({ requester: "Lab thread" }, "host-agent");
  expect(requested).toMatchObject({
    status: "approved",
    approval: { policy: "lab-installation-type", installationType: "lab" },
  });
  await updates.drain();
  expect((await updates.active())?.source?.dirty).toEqual([
    { file: "packages/server/src/a.ts", claimedBy: "Other thread" },
  ]);
  state.finishBuild!("/releases/lab-new");
  await settle();
  await updates.drain();
  expect(state.host).toBe("/releases/lab-new");
  state.restarts[0].state = { status: "succeeded", detail: "Restarted" };
  // A Host release cleanup the restart started holds the coordinator swap until it ends.
  cleaning = true;
  await updates.drain();
  expect(calls.some((call) => call.startsWith("swap"))).toBe(false);
  cleaning = false;
  await updates.drain();
  // The worker restart alone leaves the supervisor on the old release; the service restarts once,
  // before the coordinator swap.
  expect(calls.filter((call) => call === "host-service-restart")).toHaveLength(1);
  expect(calls.indexOf("host-service-restart")).toBeLessThan(
    calls.indexOf("swap /releases/old -> /releases/lab-new"),
  );
  state.outcome = {
    id: requested.id,
    status: "succeeded",
    detail: "The coordinator now runs /releases/lab-new.",
    finishedAt: "2026-11-05T12:01:00.000Z",
  };
  await updates.drain();
  const finished = (await updates.get(requested.id))!;
  expect(finished.status).toBe("succeeded");
  expect(finished.previous).toEqual({ host: "/releases/old", coordinator: "/releases/old" });
  expect(calls).toContain("prune");
  // The way back stays open while a new build is refused.
  state.buildBlocker = "The live checkout does not contain the installed build.";
  await expect(updates.request({ rollbackOf: requested.id }, "host-agent")).resolves.toMatchObject({
    status: "approved",
  });
});

test("does not start a queued Lab build when the checkout changes after approval", async () => {
  const { ports, calls, state } = fakePorts();
  const updates = new LabSelfUpdates(createLabUpdateJournal(directory), ports);
  const requested = await updates.request({}, "host-agent");

  state.buildBlocker = "The live checkout does not contain the installed build.";
  await updates.drain();
  expect(calls).not.toContain("build");
  expect((await updates.list()).find((update) => update.id === requested.id)).toMatchObject({
    status: "failed",
    steps: expect.arrayContaining([
      expect.objectContaining({ name: "build", status: "failed", detail: state.buildBlocker }),
    ]),
  });
});

test("a failed Host restart reselects the previous release and never swaps the coordinator", async () => {
  const { ports, calls, state } = fakePorts();
  const updates = new LabSelfUpdates(createLabUpdateJournal(directory), ports);
  const requested = await updates.request({}, "owner");
  await updates.drain();
  state.finishBuild!("/releases/lab-new");
  await settle();
  await updates.drain();
  state.restarts[0].state = { status: "failed", detail: "Host did not become ready" };
  await updates.drain();
  expect(state.host).toBe("/releases/old");
  expect(state.restarts).toHaveLength(2);
  const failed = (await updates.get(requested.id))!;
  expect(failed.status).toBe("failed");
  expect(failed.steps.map((step) => step.status)).toEqual(["succeeded", "rolled-back", "skipped"]);
  expect(calls.some((call) => call.startsWith("swap"))).toBe(false);
});

test("cancelling during the build stops it and leaves both releases selected", async () => {
  const { ports, calls, state } = fakePorts();
  const updates = new LabSelfUpdates(createLabUpdateJournal(directory), ports);
  const requested = await updates.request({}, "owner");
  await updates.drain();
  const running = (await updates.get(requested.id))!;
  expect((await updates.cancel(requested.id, running.revision)).status).toBe("cancelled");
  await settle();
  await updates.drain();
  expect(state.host).toBe("/releases/old");
  expect(calls).toEqual(["build"]);
  expect(await updates.active()).toBeNull();
});

test("installation management lists and cancels stuck Lab updates, source upgrades, and release upgrades with durable receipts", async () => {
  if (typeof process.getuid !== "function") return;
  chmodSync(directory, 0o700);
  const rawStateDir = path.join(directory, "state");
  mkdirSync(rawStateDir, { mode: 0o700 });
  chmodSync(rawStateDir, 0o700);
  const stateDir = realpathSync(rawStateDir);
  const { ports, state } = fakePorts();
  const updates = new LabSelfUpdates(createLabUpdateJournal(directory), ports);
  const requested = await updates.request({}, "host-agent");
  await updates.drain();
  expect((await updates.active())?.id).toBe(requested.id);

  let sourceJob = { id: randomUUID(), revision: randomUUID(), status: "pending" };
  let releaseJob = { id: randomUUID(), revision: randomUUID(), status: "approved" };
  const initialDelegation = maintenanceDelegationStatus(stateDir);
  changeMaintenanceDelegation(stateDir, {
    expectedRevision: initialDelegation.revision,
    enabled: true,
  });
  const management = new InstallationManagement(
    stateDir,
    new InstallationRestarts({ read: () => [], write: () => {} }, {} as RestartExecutor),
    undefined,
    () => ({
      installationId: "inst-lab-test",
      hostAgentTokenHash: "a".repeat(64),
      containerAgentTokenHash: "b".repeat(64),
      ownerPasswordHash: "c".repeat(64),
    }),
    {
      follow: () => null,
      settings: {
        list: () => [],
        decide: () => {
          throw new Error("unused");
        },
      },
      labUpdates: () => updates,
      sourceUpgrades: () => ({
        list: () => [sourceJob],
        decide: async (id, revision, decision) => {
          expect({ id, revision, decision }).toEqual({
            id: sourceJob.id,
            revision: sourceJob.revision,
            decision: "cancel",
          });
          sourceJob = { ...sourceJob, revision: randomUUID(), status: "cancelled" };
          return sourceJob;
        },
      }),
      releaseUpgrades: () => ({
        list: () => [releaseJob],
        decide: (id, revision, decision) => {
          expect({ id, revision, decision }).toEqual({
            id: releaseJob.id,
            revision: releaseJob.revision,
            decision: "cancel",
          });
          releaseJob = { ...releaseJob, revision: randomUUID(), status: "cancelled" };
          return releaseJob;
        },
      }),
    },
  );

  const snapshot = await management.snapshot();
  const labEntry = snapshot.jobs.find(
    (item) => item.kind === "lab-update" && item.id === requested.id,
  );
  expect(labEntry).toMatchObject({ kind: "lab-update", status: "running" });

  // Stale revision is rejected.
  await expect(
    management.cancel({
      receiptId: randomUUID(),
      authorityRevision: snapshot.authority.revision,
      kind: "lab-update",
      id: labEntry!.id,
      revision: randomUUID(),
      jobSha256: labEntry!.jobSha256,
    }),
  ).rejects.toThrow(/changed/);

  // Exact match cancels the running Lab update and unblocks a subsequent request.
  const labReceiptId = randomUUID();
  const labReceipt = await management.cancel({
    receiptId: labReceiptId,
    authorityRevision: snapshot.authority.revision,
    kind: "lab-update",
    id: labEntry!.id,
    revision: labEntry!.revision,
    jobSha256: labEntry!.jobSha256,
  });
  expect(labReceipt).toMatchObject({
    actor: "host-agent",
    status: "completed",
    result: { id: requested.id, status: "cancelled" },
  });
  expect(management.receipt(labReceiptId)).toMatchObject({ status: "completed" });
  expect((await updates.get(requested.id))?.detail).toContain("installation management");
  expect(await updates.active()).toBeNull();
  expect(state.host).toBe("/releases/old");
  const next = await updates.request({}, "host-agent");
  expect(next.status).toBe("approved");

  // Source upgrades and release upgrades are also cancellable through installation management.
  for (const kind of ["source-upgrade", "release-upgrade"] as const) {
    const entry = snapshot.jobs.find((item) => item.kind === kind)!;
    const receipt = await management.cancel({
      receiptId: randomUUID(),
      authorityRevision: snapshot.authority.revision,
      kind,
      id: entry.id,
      revision: entry.revision,
      jobSha256: entry.jobSha256,
    });
    expect(receipt).toMatchObject({ status: "completed", result: { status: "cancelled" } });
  }
});

test("runLogged settles when an exited build leaves an orphan grandchild holding stdout open", async () => {
  if (process.platform === "win32") return;
  const controller = new AbortController();
  const output = await runLogged({
    command: process.execPath,
    args: [
      "-e",
      [
        "const { spawn } = require('node:child_process');",
        "process.stdout.write('build-done\\n');",
        "spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: ['ignore', 'inherit', 'ignore'] });",
        "process.exit(0);",
      ].join(""),
    ],
    cwd: directory,
    env: process.env,
    log: path.join(directory, "orphan.log"),
    pidFile: path.join(directory, "orphan.pid"),
    signal: controller.signal,
    exitDrainGraceMs: 150,
    stopKillGraceMs: 150,
  });
  expect(output).toContain("build-done");
});

test("runLogged escalates to SIGKILL when a cancelled command ignores SIGTERM", async () => {
  if (process.platform === "win32") return;
  const controller = new AbortController();
  const readyFile = path.join(directory, "ready");
  const run = runLogged({
    command: process.execPath,
    args: [
      "-e",
      [
        "const fs = require('node:fs');",
        "process.on('SIGTERM', () => {});",
        "fs.writeFileSync(process.argv[1], 'ready');",
        "setTimeout(() => {}, 30000);",
      ].join(""),
      readyFile,
    ],
    cwd: directory,
    env: process.env,
    log: path.join(directory, "ignore-term.log"),
    pidFile: path.join(directory, "ignore-term.pid"),
    signal: controller.signal,
    stopKillGraceMs: 150,
  });
  await expect.poll(() => existsSync(readyFile), { timeout: 5_000 }).toBe(true);
  controller.abort();
  await expect(run).rejects.toThrow(/stopped \(SIGKILL\)/);
});
