import { execFileSync } from "node:child_process";
import {
  chmodSync,
  promises as fsPromises,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHeavyJobStatusReader,
  readHeavyJobStatus,
  sharedHeavyJobStatusReader,
} from "./status-reader.js";

const NOW = 1_796_680_415_658;
const DAY = 86_400_000;
const PROCESS_NAMESPACE =
  process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : undefined;
const LIVE = [
  [101, { groupId: 101, start: "start a", zombie: false }],
  [102, { groupId: 101, start: "start c", zombie: false }],
] as const;

function document(jobs: object[]) {
  return JSON.stringify({
    version: 1,
    kind: "slot",
    observedAt: NOW,
    processIdentityVersion: 1,
    processNamespace: PROCESS_NAMESPACE,
    jobs,
  });
}

describe("readHeavyJobStatus", () => {
  let root: string;
  let paseoHome: string;
  let queueDir: string;
  const processes = new Map<number, { groupId: number; start: string; zombie: boolean }>();
  const read = (env: Record<string, string> = {}, bootedAt = NOW - DAY) =>
    readHeavyJobStatus({
      paseoHome,
      env: { VORTEO_HEAVY_QUEUE_DIR: queueDir, ...env },
      homedir: root,
      listProcesses: async () => processes,
      bootedAt,
      now: NOW,
    });

  beforeEach(() => {
    processes.clear();
    for (const [pid, process] of LIVE) processes.set(pid, process);
    root = mkdtempSync(path.join(tmpdir(), "heavy-job-status-"));
    paseoHome = path.join(root, "paseo-home");
    queueDir = path.join(root, "queue");
    mkdirSync(paseoHome, { recursive: true });
    mkdirSync(queueDir, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("reports nothing for an environment whose queue never wrote a status file", async () => {
    await expect(read()).resolves.toEqual({ status: null, source: "none", error: null });
  });

  it("reads the queue folder's status file and drops jobs whose process has ended", async () => {
    writeFileSync(
      path.join(queueDir, "heavy-job-status.v1"),
      document([
        { id: "a", label: "server build", state: "running", pid: 101, processStart: "start a" },
        { id: "b", label: "killed typecheck", state: "waiting", pid: 999, processStart: "start b" },
        {
          id: "c",
          label: "web build",
          state: "waiting",
          pid: 102,
          processStart: "start c",
          wait: { reason: "slot" },
        },
        { id: "legacy", label: "unverifiable build", state: "running", pid: 101 },
      ]),
    );
    const result = await read();
    expect(result.source).toBe("file");
    expect(result.status?.jobs.map((job) => job.id)).toEqual(["a", "c"]);
    expect(result.status).not.toHaveProperty("processNamespace");
    expect(result.status).not.toHaveProperty("processIdentityVersion");
    expect(result.status?.jobs[0]).not.toHaveProperty("processStart");
  });

  it("drops a saved running job when its process ID was reused", async () => {
    const readActualProcess = () =>
      readHeavyJobStatus({
        paseoHome,
        env: { VORTEO_HEAVY_QUEUE_DIR: queueDir },
        bootedAt: NOW - DAY,
        now: NOW,
      });
    const saveProcessStart = (processStart: string) => {
      writeFileSync(
        path.join(queueDir, "heavy-job-status.v1"),
        document([
          { id: "saved", label: "saved build", state: "running", pid: process.pid, processStart },
        ]),
      );
    };
    saveProcessStart("old start");
    expect((await readActualProcess()).status?.jobs).toEqual([]);

    const actualStart = execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", TZ: "UTC0" },
    }).trim();
    saveProcessStart(actualStart);
    expect((await readActualProcess()).status?.jobs.map((job) => job.id)).toEqual(["saved"]);
  });

  it("keeps a running job after its wrapper exits until its group ends", async () => {
    writeFileSync(
      path.join(queueDir, "heavy-job-status.v1"),
      document([
        {
          id: "a",
          label: "server build",
          state: "running",
          pid: 999,
          processGroupId: 555,
          processStart: "child start",
        },
      ]),
    );
    processes.set(555, { groupId: 555, start: "child start", zombie: false });
    expect((await read()).status?.jobs.map((job) => job.id)).toEqual(["a"]);
    processes.set(555, { groupId: 555, start: "reused leader", zombie: false });
    expect((await read()).status?.jobs).toEqual([]);
    processes.delete(555);
    processes.set(556, { groupId: 555, start: "unverified member", zombie: false });
    expect((await read()).status?.jobs).toEqual([]);
  });

  it.skipIf(process.platform !== "linux")(
    "drops matching process IDs from another PID namespace",
    async () => {
      const saved = JSON.parse(
        document([
          { id: "a", label: "old build", state: "running", pid: 101, processStart: "start a" },
        ]),
      );
      saved.processNamespace = "pid:[0]";
      writeFileSync(path.join(queueDir, "heavy-job-status.v1"), JSON.stringify(saved));
      expect((await read()).status?.jobs).toEqual([]);
    },
  );

  it("verifies snapshots across time zones and shows an install gate only while its marker matches", async () => {
    const marker = path.join(root, "builds-gate.json");
    const env = { VORTEO_HEAVY_QUEUE_DIR: queueDir, VORTEO_BUILDS_GATE_MARKER: marker };
    const queueScript = new URL("../../../../../scripts/heavy-job.mjs", import.meta.url);
    const writeSnapshot = (addJob: boolean) =>
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `import fs from "node:fs";
        import { enqueue, processIdentity, readQueue, writeQueueStatus } from ${JSON.stringify(queueScript.href)};
        const [dir, gateMarker, owner, addJob] = process.argv.slice(1);
        const pid = Number(owner);
        if (addJob === "true") {
          const now = Date.now();
          const holder = enqueue(dir, { label: "older live holder", pid, now,
            identity: processIdentity(pid) });
          const older = JSON.parse(fs.readFileSync(holder, "utf8"));
          fs.writeFileSync(holder, JSON.stringify({ ...older, startedAt: now }));
          enqueue(dir, { label: "queued job", pid, now: now + 1,
            identity: processIdentity(pid, { forStatus: true }) });
        }
        writeQueueStatus(dir, readQueue(dir, { gateMarker }));`,
          queueDir,
          marker,
          String(process.pid),
          String(addJob),
        ],
        { env: { ...process.env, TZ: "Pacific/Honolulu" } },
      );
    const readSnapshot = () => readHeavyJobStatus({ paseoHome, env });
    const startedAt = Date.now();
    writeFileSync(marker, JSON.stringify({ pid: process.pid }));
    if (process.platform === "linux") {
      writeSnapshot(false);
      expect((await readSnapshot()).status?.jobs.map((job) => job.label)).toEqual([
        "Builds install gate",
      ]);
      const statusFile = path.join(queueDir, "heavy-job-status.v1");
      const snapshot = JSON.parse(readFileSync(statusFile, "utf8"));
      writeFileSync(statusFile, JSON.stringify({ ...snapshot, processNamespace: "pid:[0]" }));
      expect((await readSnapshot()).status?.jobs).toEqual([]);
    }
    writeSnapshot(true);
    expect((await readSnapshot()).status?.jobs.map((job) => job.label)).toEqual([
      "Builds install gate",
      "older live holder",
      "queued job",
    ]);

    writeFileSync(marker, JSON.stringify({ pid: process.pid, startedAt: startedAt - DAY }));
    expect((await readSnapshot()).status?.jobs.map((job) => job.label)).toEqual([
      "older live holder",
      "queued job",
    ]);
    writeSnapshot(false);
    expect((await readSnapshot()).status?.jobs.map((job) => job.label)).toEqual([
      "older live holder",
      "queued job",
    ]);

    for (const markerStart of [startedAt, "unparseable start"]) {
      writeFileSync(marker, JSON.stringify({ pid: process.pid, startedAt: markerStart }));
      writeSnapshot(false);
      expect((await readSnapshot()).status?.jobs.map((job) => job.label)).toEqual([
        "Builds install gate",
        "older live holder",
        "queued job",
      ]);
    }

    rmSync(marker);
    expect((await readSnapshot()).status?.jobs.map((job) => job.label)).toEqual([
      "older live holder",
      "queued job",
    ]);
  });

  it("uses PID liveness only for a whole legacy snapshot", async () => {
    const jobs = [{ id: "legacy", label: "older build", state: "running", pid: process.pid }];
    const file = path.join(queueDir, "heavy-job-status.v1");
    writeFileSync(file, JSON.stringify({ version: 1, kind: "slot", observedAt: NOW, jobs }));
    expect((await read()).status?.jobs.map((job) => job.id)).toEqual(["legacy"]);
    writeFileSync(file, document(jobs));
    expect((await read()).status?.jobs).toEqual([]);
  });

  it("reports a process observation failure instead of an idle queue", async () => {
    writeFileSync(
      path.join(queueDir, "heavy-job-status.v1"),
      document([
        { id: "a", label: "server build", state: "running", pid: 101, processStart: "start a" },
      ]),
    );
    await expect(
      readHeavyJobStatus({
        paseoHome,
        env: { VORTEO_HEAVY_QUEUE_DIR: queueDir },
        now: NOW,
        bootedAt: NOW - DAY,
        async listProcesses() {
          throw new Error("process observation failed");
        },
      }),
    ).resolves.toEqual({
      status: null,
      source: "file",
      error: "The heavy-job status file was not read: its processes could not be checked.",
    });
  });

  it("keeps a Factory recovery row until its marker clears", async () => {
    const marker = path.join(queueDir, ".factory-heavy-run");
    writeFileSync(marker, "{}");
    writeFileSync(
      path.join(queueDir, "heavy-job-status.v1"),
      document([
        { id: ".factory-heavy-run", label: "Factory gate recovery", state: "running", pid: 999 },
      ]),
    );
    expect((await read()).status?.jobs.map((job) => job.id)).toEqual([".factory-heavy-run"]);
    rmSync(marker);
    expect((await read()).status?.jobs).toEqual([]);
  });

  it("ignores a status file written before the computer last started", async () => {
    // After a restart the old file's process ids can belong to unrelated processes.
    writeFileSync(
      path.join(queueDir, "heavy-job-status.v1"),
      document([{ id: "a", label: "server build", state: "running", pid: 101 }]),
    );
    expect(await read({}, NOW + 60_000)).toEqual({ status: null, source: "none", error: null });
  });

  it("refuses a FIFO without opening it", async () => {
    const file = path.join(queueDir, "heavy-job-status.v1");
    execFileSync("mkfifo", [file]);
    const open = vi.spyOn(fsPromises, "open");
    try {
      expect(await read()).toMatchObject({
        status: null,
        source: "file",
        error: expect.any(String),
      });
      expect(open.mock.calls.some(([target]) => target === file)).toBe(false);
    } finally {
      open.mockRestore();
    }
  });

  it("refuses a status file that is a symlink, oversized or not a status document", async () => {
    const elsewhere = path.join(root, "elsewhere");
    writeFileSync(elsewhere, document([]));
    const file = path.join(queueDir, "heavy-job-status.v1");
    symlinkSync(elsewhere, file);
    expect(await read()).toMatchObject({ status: null, source: "file", error: expect.any(String) });

    rmSync(file);
    writeFileSync(file, " ".repeat(1024 * 1024 + 1));
    expect(await read()).toMatchObject({ status: null, error: expect.any(String) });

    writeFileSync(file, JSON.stringify({ secret: "not a status" }));
    const refused = await read();
    expect(refused).toMatchObject({ status: null, error: expect.any(String) });
    // The file's contents never come back in the error.
    expect(refused.error).not.toContain("secret");

    // A time no clock can show, here nanoseconds, would also pass the boot check.
    writeFileSync(
      file,
      JSON.stringify({ version: 1, kind: "slot", observedAt: NOW * 1_000_000, jobs: [] }),
    );
    expect(await read()).toMatchObject({ status: null, source: "file", error: expect.any(String) });
  });

  it("deduplicates verified rows by id preferring running and ignoring stale duplicates", async () => {
    processes.set(103, { groupId: 103, start: "start d", zombie: false });
    writeFileSync(
      path.join(queueDir, "heavy-job-status.v1"),
      document([
        {
          id: "dup-job",
          label: "server build",
          state: "waiting",
          pid: 101,
          processStart: "start a",
          arrivedAt: NOW - 10_000,
          agentId: "thread-alpha",
          wait: { reason: "slot", text: "Waiting." },
        },
        {
          id: "other-job",
          label: "typecheck",
          state: "waiting",
          pid: 103,
          processStart: "start d",
          arrivedAt: NOW - 5_000,
          agentId: "thread-beta",
          wait: { reason: "slot", text: "Behind." },
        },
        {
          id: "dup-job",
          label: "server build",
          state: "running",
          pid: 102,
          processGroupId: 101,
          processStart: "start a",
          startedAt: NOW - 3_000,
        },
        {
          id: "dup-job",
          label: "forged stale duplicate",
          state: "running",
          pid: 102,
          processStart: "stale-start-never-matches",
          startedAt: NOW - 99_000,
          arrivedAt: NOW - 99_000,
          agentId: "stale-thread",
          processGroupId: 999,
        },
      ]),
    );

    const result = await read();
    expect(result.error).toBeNull();
    expect(result.status?.jobs).toEqual([
      {
        id: "dup-job",
        label: "server build",
        state: "running",
        pid: 102,
        processGroupId: 101,
        arrivedAt: NOW - 10_000,
        startedAt: NOW - 3_000,
        agentId: "thread-alpha",
      },
      {
        id: "other-job",
        label: "typecheck",
        state: "waiting",
        pid: 103,
        arrivedAt: NOW - 5_000,
        agentId: "thread-beta",
        wait: { reason: "slot", text: "Behind." },
      },
    ]);
  });

  it("reads the file a private settings file names, refuses world-writable files, and enforces budget/hold time ranges", async () => {
    const gate = path.join(root, "gate", "heavy-job-status.v1");
    mkdirSync(path.dirname(gate));
    writeFileSync(
      gate,
      document([
        { id: "g", label: "gate job", state: "running", pid: 101, processStart: "start a" },
      ]),
    );
    chmodSync(gate, 0o644);
    const settings = path.join(paseoHome, "heavy-jobs.json");
    writeFileSync(settings, JSON.stringify({ statusFile: gate }), { mode: 0o600 });
    expect((await read()).status?.jobs.map((job) => job.id)).toEqual(["g"]);

    // Refused, not absent, so the card shows why instead of hiding.
    chmodSync(settings, 0o666);
    expect(await read()).toMatchObject({ status: null, source: "file", error: expect.any(String) });

    chmodSync(settings, 0o600);
    chmodSync(gate, 0o666);
    expect(await read()).toMatchObject({ status: null, source: "file", error: expect.any(String) });

    // Out-of-range budget/hold times are refused.
    chmodSync(gate, 0o644);
    writeFileSync(
      gate,
      JSON.stringify({
        version: 1,
        kind: "budget",
        observedAt: NOW,
        budget: { cores: 10, targetPercent: 80, measuredAt: NOW * 1_000_000 },
        jobs: [],
      }),
    );
    expect(await read()).toMatchObject({ status: null, source: "file", error: expect.any(String) });

    writeFileSync(
      gate,
      JSON.stringify({
        version: 1,
        kind: "budget",
        observedAt: NOW,
        hold: { reason: "quiet", until: NOW * 1_000_000 },
        jobs: [],
      }),
    );
    expect(await read()).toMatchObject({ status: null, source: "file", error: expect.any(String) });
  });
});

describe("createHeavyJobStatusReader", () => {
  it("never starts a second read while one is pending, and answers within its time limit", async () => {
    let clock = 0;
    let calls = 0;
    const reader = createHeavyJobStatusReader({
      paseoHome: "/nowhere",
      now: () => clock,
      timeoutMs: 300,
      // A status file on a hung disk: the read never settles.
      read: () => {
        calls += 1;
        return new Promise(() => {});
      },
    });
    const first = await reader.read();
    clock += 60_000;
    // Once the pending read is past its time limit, later requests are answered at once.
    const second = await Promise.race([
      reader.read(),
      new Promise((resolve) => setTimeout(() => resolve("waited"), 100)),
    ]);
    expect(calls).toBe(1);
    expect(first).toMatchObject({ status: null, source: "file", error: expect.any(String) });
    expect(second).toEqual(first);
  });

  it("is shared by every connection to the daemon", () => {
    expect(sharedHeavyJobStatusReader("/home-a")).toBe(sharedHeavyJobStatusReader("/home-a"));
    expect(sharedHeavyJobStatusReader("/home-a")).not.toBe(sharedHeavyJobStatusReader("/home-b"));
  });
});
