import { spawn, type ChildProcess } from "node:child_process";
import nativeFs, {
  closeSync,
  constants,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { FileBootstrapRequestJournal } from "./coordinator-bootstrap-journal.js";
import { journalKernel, realJournalKernel, substituteJournalKernel } from "./journal-kernel.js";
import { createInProcessJournalKernel } from "./test-utils/in-process-journal-kernel.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const step of cleanup.splice(0).toReversed()) step();
});

function journalDirectory(): string {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), "bootstrap-lock-")));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Another process holds the journal flock for `holdMs`, as the coordinator
 * loop or a Host status read would. Resolves once the lock is held. */
async function holdLock(directory: string, holdMs: number): Promise<ChildProcess> {
  const holder = spawn(
    "/usr/bin/python3",
    [
      "-I",
      "-c",
      [
        "import fcntl, os, sys, time",
        "fd = os.open(sys.argv[1], os.O_RDWR)",
        "fcntl.flock(fd, fcntl.LOCK_EX)",
        "print('locked', flush=True)",
        "time.sleep(float(sys.argv[2]))",
      ].join("\n"),
      path.join(directory, "coordinator-bootstrap.lock"),
      String(holdMs / 1000),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  cleanup.push(() => holder.kill());
  await new Promise<void>((resolve, reject) => {
    holder.once("error", reject);
    holder.stdout!.once("data", () => resolve());
  });
  return holder;
}

test("a writer waits for another process to release the journal lock", async () => {
  const directory = journalDirectory();
  const journal = new FileBootstrapRequestJournal(directory, { lockWaitMs: 5000 });
  journal.writeLifecycle([]);
  await holdLock(directory, 400);
  const started = Date.now();
  journal.writeLifecycle([]);
  expect(Date.now() - started).toBeGreaterThanOrEqual(200);
  expect(journal.readLifecycle()).toEqual([]);
});

// The 2026-10-22 automatic renewal failed at promotion because another process (the coordinator
// loop or a Host status read) briefly held the journal lock. A journal with the default wait
// budget, as promotion uses, must wait for it.
test("a writer with the default wait budget waits for a brief holder in another process", async () => {
  const directory = journalDirectory();
  const journal = new FileBootstrapRequestJournal(directory);
  journal.writeLifecycle([]);
  await holdLock(directory, 500);
  const started = Date.now();
  journal.writeLifecycle([]);
  expect(Date.now() - started).toBeGreaterThanOrEqual(200);
  expect(journal.readLifecycle()).toEqual([]);
});

test("a writer refuses once the wait budget is spent", async () => {
  const directory = journalDirectory();
  const journal = new FileBootstrapRequestJournal(directory, { lockWaitMs: 300 });
  journal.writeLifecycle([]);
  await holdLock(directory, 10_000);
  const started = Date.now();
  expect(() => journal.writeLifecycle([])).toThrow("storage is busy");
  expect(Date.now() - started).toBeGreaterThanOrEqual(300);
});

test("nested use within one process refuses without waiting", () => {
  const directory = journalDirectory();
  const journal = new FileBootstrapRequestJournal(directory, { lockWaitMs: 5000 });
  journal.writeLifecycle([]);
  const started = Date.now();
  journal.withRecoveryTransaction(() => {
    expect(() => new FileBootstrapRequestJournal(directory).writeLifecycle([])).toThrow(
      "storage is busy",
    );
  });
  expect(Date.now() - started).toBeLessThan(2000);
});

test("the journal runs the real lock and flush, and only a test run can substitute them", () => {
  expect(journalKernel()).toBe(realJournalKernel);
  expect(Object.isFrozen(realJournalKernel)).toBe(true);
  // The default flush reaches the drive flush; the in-process substitute does not.
  const directory = journalDirectory();
  const descriptor = openSync(directory, constants.O_RDONLY);
  const flushed: number[] = [];
  const flush = vi.spyOn(nativeFs, "fsyncSync").mockImplementation((target) => {
    flushed.push(target);
  });
  syncBuiltinESMExports();
  try {
    journalKernel().sync(descriptor);
    createInProcessJournalKernel().sync(descriptor);
    expect(flushed).toEqual([descriptor]);
  } finally {
    flush.mockRestore();
    syncBuiltinESMExports();
    closeSync(descriptor);
  }
  const runner = process.env.VITEST;
  delete process.env.VITEST;
  try {
    expect(() => substituteJournalKernel(createInProcessJournalKernel())).toThrow(
      "only be substituted in a test run",
    );
  } finally {
    process.env.VITEST = runner;
  }
  expect(journalKernel()).toBe(realJournalKernel);
});

test("the in-process kernel refuses a second holder until the first closes", () => {
  const directory = journalDirectory();
  const journal = new FileBootstrapRequestJournal(directory);
  journal.writeLifecycle([]);
  const lockFile = path.join(directory, "coordinator-bootstrap.lock");
  const kernel = createInProcessJournalKernel();
  const first = openSync(lockFile, constants.O_RDWR);
  const second = openSync(lockFile, constants.O_RDWR);
  kernel.lock(first, 0);
  kernel.lock(first, 0);
  expect(() => kernel.lock(second, 0)).toThrow("held");
  kernel.close(first);
  kernel.lock(second, 0);
  kernel.close(second);
  expect(() => kernel.sync(second)).toThrow();
});
