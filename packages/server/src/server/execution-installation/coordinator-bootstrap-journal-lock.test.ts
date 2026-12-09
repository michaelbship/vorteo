import nativeChildProcess, { spawn, spawnSync, type ChildProcess } from "node:child_process";
import nativeFs, {
  closeSync,
  constants,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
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
      path.join(directory, lockFileName),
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

const lockFileName = "coordinator-bootstrap.lock";

/** Asks from another process, without waiting, whether the journal flock is free. */
function lockIsFreeForAnotherProcess(directory: string): boolean {
  const probe = spawnSync(
    "/usr/bin/python3",
    [
      "-I",
      "-c",
      [
        "import fcntl, os, sys",
        "fd = os.open(sys.argv[1], os.O_RDWR)",
        "try:",
        "    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)",
        "except BlockingIOError:",
        "    sys.exit(75)",
      ].join("\n"),
      path.join(directory, lockFileName),
    ],
    { stdio: "ignore" },
  );
  if (probe.status !== 0 && probe.status !== 75) throw new Error("Lock probe did not run");
  return probe.status === 0;
}

/** Runs journal code in a separate Node process, as a second daemon or the coordinator would. */
function journalProcess(directory: string, body: string): ChildProcess {
  const driver = path.join(directory, `driver-${cleanup.length}.mjs`);
  const journalModule = new URL("./coordinator-bootstrap-journal.ts", import.meta.url).href;
  writeFileSync(
    driver,
    [
      `import { FileBootstrapRequestJournal } from ${JSON.stringify(journalModule)};`,
      `const journal = new FileBootstrapRequestJournal(${JSON.stringify(directory)}, { lockWaitMs: 20_000 });`,
      body,
    ].join("\n"),
    { mode: 0o600 },
  );
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), driver], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  cleanup.push(() => child.kill("SIGKILL"));
  return child;
}

function exited(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => child.once("exit", () => resolve()));
}

function firstLine(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdout!.once("data", (bytes: Buffer) => resolve(bytes.toString("utf8").trim()));
  });
}

/** Counts the processes a journal transaction starts through the synchronous helper call. */
function countHelperStarts(operation: () => void): string[] {
  const started: string[] = [];
  const original = nativeChildProcess.execFileSync;
  const spy = vi.spyOn(nativeChildProcess, "execFileSync").mockImplementation(((
    ...call: Parameters<typeof original>
  ) => {
    started.push(String(call[0]));
    return original(...call);
  }) as typeof original);
  syncBuiltinESMExports();
  try {
    operation();
  } finally {
    spy.mockRestore();
    syncBuiltinESMExports();
  }
  return started;
}

function asPlatform(platform: NodeJS.Platform, operation: () => void): void {
  const actual = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...actual, value: platform });
  try {
    operation();
  } finally {
    Object.defineProperty(process, "platform", actual);
  }
}

const lockDuringOpen = 0x20;

/** Records the numeric flags of every open made while `operation` runs. */
function recordOpenFlags(operation: () => void): number[] {
  const flags: number[] = [];
  const open = nativeFs.openSync;
  const spy = vi.spyOn(nativeFs, "openSync").mockImplementation(((
    ...call: Parameters<typeof open>
  ) => {
    if (typeof call[1] === "number") flags.push(call[1]);
    return open(...call);
  }) as typeof open);
  syncBuiltinESMExports();
  try {
    operation();
  } finally {
    spy.mockRestore();
    syncBuiltinESMExports();
  }
  return flags;
}

function openDescriptors(): number {
  return readdirSync("/dev/fd").length;
}

// The lock used to cost one Python start per transaction, with the daemon's event loop stopped
// for it. macOS takes the same flock during open, so nothing is started there. A locked open
// that could block would hang the daemon against its own lock, so each must be non-blocking.
test.skipIf(process.platform !== "darwin")(
  "a transaction on macOS takes the journal lock without starting a process",
  () => {
    const directory = journalDirectory();
    const journal = new FileBootstrapRequestJournal(directory);
    let flags: number[] = [];
    const started = countHelperStarts(() => {
      flags = recordOpenFlags(() => {
        journal.writeLifecycle([]);
        journal.writeLifecycle([]);
        expect(journal.lifecycleAdmissionAvailable()).toBe(true);
      });
    });
    expect(started).toEqual([]);
    const locked = flags.filter((value) => (value & lockDuringOpen) !== 0);
    expect(locked.length).toBeGreaterThan(0);
    expect(locked.filter((value) => (value & constants.O_NONBLOCK) === 0)).toEqual([]);
  },
);

// Publishing a new lock file already holds its lock; the transaction must not wait for itself.
test("the first transaction in a new folder does not wait for its own lock", () => {
  const directory = journalDirectory();
  const journal = new FileBootstrapRequestJournal(directory, { lockWaitMs: 5000 });
  const started = Date.now();
  journal.writeLifecycle([]);
  expect(Date.now() - started).toBeLessThan(2000);
  expect(lockIsFreeForAnotherProcess(directory)).toBe(true);
});

// Only macOS has the open flag. Everywhere else the flag's value means something different or
// nothing, so the lock must keep coming from the helper exactly as before.
test("off macOS the journal lock still comes from the Python helper", () => {
  const directory = journalDirectory();
  const journal = new FileBootstrapRequestJournal(directory);
  let started: string[] = [];
  let wasFreeInside = true;
  function transact(): void {
    journal.writeLifecycle([]);
    journal.withRecoveryTransaction(() => {
      wasFreeInside = lockIsFreeForAnotherProcess(directory);
    });
  }
  function countOffMacOS(): void {
    asPlatform("linux", () => {
      started = countHelperStarts(transact);
    });
  }
  const flags = recordOpenFlags(countOffMacOS);
  expect(wasFreeInside).toBe(false);
  // One start publishes the new lock file already locked, one serves the second transaction.
  expect(started).toEqual(["/usr/bin/python3", "/usr/bin/python3"]);
  expect(flags.filter((value) => (value & lockDuringOpen) !== 0)).toEqual([]);
});

// The previous release takes the lock through this helper on a descriptor it opened plainly.
// During an upgrade both run at once, so each must be excluded by the other.
test("the previous release's lock helper is refused during a transaction and succeeds after", () => {
  const directory = journalDirectory();
  const journal = new FileBootstrapRequestJournal(directory);
  journal.writeLifecycle([]);
  const previousHelper = [
    "import fcntl, sys, time",
    "deadline = time.monotonic() + float(sys.argv[1])",
    "delay = 0.01",
    "while True:",
    "    try:",
    "        fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)",
    "        break",
    "    except BlockingIOError:",
    "        if time.monotonic() >= deadline:",
    "            sys.exit(75)",
    "        time.sleep(delay)",
    "        delay = min(delay * 2, 0.25)",
  ].join("\n");
  function previousReleaseLocks(): number | null {
    const descriptor = openSync(
      path.join(directory, lockFileName),
      constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      return spawnSync("/usr/bin/python3", ["-I", "-B", "-c", previousHelper, "0.2"], {
        stdio: ["ignore", "ignore", "ignore", descriptor],
      }).status;
    } finally {
      closeSync(descriptor);
    }
  }
  journal.withRecoveryTransaction(() => {
    expect(previousReleaseLocks()).toBe(75);
  });
  expect(previousReleaseLocks()).toBe(0);
});

// A lock file this journal did not publish belongs to an older writer that does not take the
// kernel lock. It must be refused and left exactly as found.
test("a lock file with foreign content is refused and left intact", () => {
  const directory = journalDirectory();
  const lockFile = path.join(directory, lockFileName);
  writeFileSync(lockFile, "other owner", { mode: 0o600 });
  const journal = new FileBootstrapRequestJournal(directory, { lockWaitMs: 300 });
  expect(() => journal.writeLifecycle([])).toThrow("storage is busy");
  expect(readFileSync(lockFile, "utf8")).toBe("other owner");
  expect(lockIsFreeForAnotherProcess(directory)).toBe(true);
});

test("another process cannot take the journal lock while a transaction runs, and can after", () => {
  const directory = journalDirectory();
  const journal = new FileBootstrapRequestJournal(directory);
  journal.writeLifecycle([]);
  journal.withRecoveryTransaction(() => {
    expect(lockIsFreeForAnotherProcess(directory)).toBe(false);
  });
  expect(lockIsFreeForAnotherProcess(directory)).toBe(true);
});

// A daemon killed inside a transaction must not leave the installation locked, and a process it
// started earlier that outlives it (the session host keeps such processes) must not keep the lock.
test("a holder killed inside a transaction frees the lock at once, even when its child lives on", async () => {
  const directory = journalDirectory();
  const journal = new FileBootstrapRequestJournal(directory, { lockWaitMs: 300 });
  journal.writeLifecycle([]);
  const holder = journalProcess(
    directory,
    [
      `import { spawn } from "node:child_process";`,
      `import { writeSync } from "node:fs";`,
      `journal.withRecoveryTransaction(() => {`,
      `  const survivor = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" });`,
      `  survivor.unref();`,
      `  writeSync(1, survivor.pid + "\\n");`,
      `  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);`,
      `});`,
    ].join("\n"),
  );
  const survivor = Number(await firstLine(holder));
  cleanup.push(() => {
    try {
      process.kill(survivor, "SIGKILL");
    } catch {
      // Already gone.
    }
  });
  expect(() => journal.writeLifecycle([])).toThrow("storage is busy");
  holder.kill("SIGKILL");
  await exited(holder);
  expect(() => process.kill(survivor, 0)).not.toThrow();
  expect(lockIsFreeForAnotherProcess(directory)).toBe(true);
  journal.writeLifecycle([]);
  expect(journal.readLifecycle()).toEqual([]);
});

test("two processes writing through the journal lose no update", async () => {
  // No lock file exists yet, so the two also race to publish it.
  const directory = journalDirectory();
  const counter = path.join(directory, "counter");
  writeFileSync(counter, "0", { mode: 0o600 });
  const rounds = 100;
  const writer = [
    `import { readFileSync, writeFileSync } from "node:fs";`,
    `for (let round = 0; round < ${rounds}; round += 1)`,
    `  journal.withRecoveryTransaction(() => {`,
    `    const current = Number(readFileSync(${JSON.stringify(counter)}, "utf8"));`,
    `    writeFileSync(${JSON.stringify(counter)}, String(current + 1));`,
    `  });`,
  ].join("\n");
  const writers = [journalProcess(directory, writer), journalProcess(directory, writer)];
  await Promise.all(writers.map(exited));
  expect(writers.map((child) => child.exitCode)).toEqual([0, 0]);
  expect(Number(readFileSync(counter, "utf8"))).toBe(2 * rounds);
});

// The macOS flag is a number the kernel could ignore, and a file system may grant a lock it
// does not enforce. Either would open the file unlocked; the journal must refuse with a message
// the owner can act on, run nothing, and leave no descriptor open.
test.skipIf(process.platform !== "darwin")(
  "a lock that the open did not really take is refused",
  () => {
    const directory = journalDirectory();
    const journal = new FileBootstrapRequestJournal(directory, { lockWaitMs: 300 });
    journal.writeLifecycle([]);
    const before = openDescriptors();
    const open = nativeFs.openSync;
    const spy = vi.spyOn(nativeFs, "openSync").mockImplementation(((
      ...call: Parameters<typeof open>
    ) => {
      const [file, flags, mode] = call;
      return open(file, typeof flags === "number" ? flags & ~lockDuringOpen : flags, mode);
    }) as typeof open);
    const reported = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    syncBuiltinESMExports();
    let ran = false;
    try {
      expect(() =>
        journal.withRecoveryTransaction(() => {
          ran = true;
        }),
      ).toThrow(`lock is not enforced for ${directory}`);
      expect(reported).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      reported.mockRestore();
      syncBuiltinESMExports();
    }
    expect(ran).toBe(false);
    expect(openDescriptors()).toBe(before);
    journal.writeLifecycle([]);
  },
);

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
  const lockFile = path.join(directory, lockFileName);
  const kernel = createInProcessJournalKernel();
  const first = openSync(lockFile, constants.O_RDWR);
  const second = openSync(lockFile, constants.O_RDWR);
  expect(kernel.lock(first, 0, lockFile)).toBe(first);
  expect(kernel.lock(first, 0, lockFile)).toBe(first);
  expect(() => kernel.lock(second, 0, lockFile)).toThrow("held");
  kernel.close(first);
  expect(kernel.lock(second, 0, lockFile)).toBe(second);
  kernel.close(second);
  expect(() => kernel.sync(second)).toThrow();
});
