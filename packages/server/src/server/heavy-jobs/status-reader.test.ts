import { execFileSync } from "node:child_process";
import {
  promises as fsPromises,
  mkdirSync,
  mkdtempSync,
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
const LIVE = new Set([101, 102]);

function document(jobs: object[]) {
  return JSON.stringify({ version: 1, kind: "slot", observedAt: NOW, jobs });
}

describe("readHeavyJobStatus", () => {
  let root: string;
  let paseoHome: string;
  let queueDir: string;
  const groups = new Set<number>();
  const read = (env: Record<string, string> = {}, bootedAt = NOW - DAY) =>
    readHeavyJobStatus({
      paseoHome,
      env: { VORTEO_HEAVY_QUEUE_DIR: queueDir, ...env },
      homedir: root,
      isAlive: (pid) => LIVE.has(pid),
      liveGroups: async () => groups,
      bootedAt,
      now: NOW,
    });

  beforeEach(() => {
    groups.clear();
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
        { id: "a", label: "server build", state: "running", pid: 101 },
        { id: "b", label: "killed typecheck", state: "waiting", pid: 999 },
        { id: "c", label: "web build", state: "waiting", pid: 102, wait: { reason: "slot" } },
      ]),
    );
    const result = await read();
    expect(result.source).toBe("file");
    expect(result.status?.jobs.map((job) => job.id)).toEqual(["a", "c"]);
  });

  it("keeps a running job after its wrapper exits until its group ends", async () => {
    writeFileSync(
      path.join(queueDir, "heavy-job-status.v1"),
      document([
        { id: "a", label: "server build", state: "running", pid: 999, processGroupId: 555 },
      ]),
    );
    groups.add(555);
    expect((await read()).status?.jobs.map((job) => job.id)).toEqual(["a"]);
    groups.clear();
    expect((await read()).status?.jobs).toEqual([]);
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
