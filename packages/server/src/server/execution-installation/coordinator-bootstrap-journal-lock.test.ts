import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  existsSync,
  constants,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { FileBootstrapRequestJournal } from "./coordinator-bootstrap-journal.js";
import {
  O_EXLOCK,
  lockDuringOpen,
  lockWithHelper,
  platformJournalLock,
  type JournalLock,
  type OpenWithFlags,
} from "./journal-lock.js";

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

// The previous release takes the lock with this helper on a descriptor it opened plainly.
const previousReleaseHelper = [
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

/** Exit status of the previous release's helper asking for the lock for 0.2 s: 0 took it, 75 refused. */
function previousReleaseLocks(directory: string): number | null {
  const descriptor = openSync(
    path.join(directory, lockFileName),
    constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    return spawnSync("/usr/bin/python3", ["-I", "-B", "-c", previousReleaseHelper, "0.2"], {
      stdio: ["ignore", "ignore", "ignore", descriptor],
    }).status;
  } finally {
    closeSync(descriptor);
  }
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

function openDescriptors(): number {
  return readdirSync("/dev/fd").length;
}

/** Passes every lock on to `lock` and counts them. */
function counted(lock: JournalLock): { lock: JournalLock; taken: () => number } {
  let taken = 0;
  return {
    lock: (descriptor, waitMs, file) => {
      taken += 1;
      return lock(descriptor, waitMs, file);
    },
    taken: () => taken,
  };
}

const runsOnMacOS = process.platform === "darwin";

/**
 * open(2) for the macOS lock on this machine. On macOS it is the real one. Elsewhere the flag
 * means nothing, so each open that carries it is followed by a real non-blocking flock on the
 * new descriptor, taken through another process that shares the descriptor, which is what macOS
 * does inside such an open. Every other open is the real one on every platform.
 */
const kernelOpen: OpenWithFlags = (file, flags) => {
  if (runsOnMacOS || (flags & O_EXLOCK) === 0) return openSync(file, flags);
  const descriptor = openSync(file, flags & ~O_EXLOCK);
  const locked = spawnSync(
    "/usr/bin/python3",
    [
      "-I",
      "-c",
      [
        "import fcntl, sys",
        "try:",
        "    fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)",
        "except BlockingIOError:",
        "    sys.exit(75)",
      ].join("\n"),
    ],
    { stdio: ["ignore", "ignore", "ignore", descriptor] },
  );
  if (locked.status === 0) return descriptor;
  closeSync(descriptor);
  if (locked.status !== 75) throw new Error("Simulated open lock did not run");
  throw Object.assign(new Error("EAGAIN: resource temporarily unavailable, open"), {
    code: "EAGAIN",
  });
};

/** Another process holds the journal flock, writes `marker` just before releasing it after
 * `holdMs`, then exits. Resolves once the lock is held. */
async function holdThenMark(directory: string, holdMs: number, marker: string): Promise<void> {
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
        "open(sys.argv[3], 'w').close()",
        "fcntl.flock(fd, fcntl.LOCK_UN)",
      ].join("\n"),
      path.join(directory, lockFileName),
      String(holdMs / 1000),
      marker,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  cleanup.push(() => holder.kill());
  await firstLine(holder);
}

test("the journal takes its lock during open on macOS and through the helper elsewhere", () => {
  expect(platformJournalLock("linux")).toBe(lockWithHelper);
  expect(platformJournalLock("darwin")).not.toBe(lockWithHelper);
});

// The lock used to cost one Python start per transaction, with the daemon's event loop stopped
// for it. macOS takes the same flock during open. It is the same lock the previous release takes,
// so each must exclude the other during an upgrade. A locked open that could block would hang
// the daemon against its own lock, so every one must be non-blocking.
test("the macOS lock excludes the previous release's helper both ways and leaves nothing open", () => {
  const directory = journalDirectory();
  const flags: number[] = [];
  const recordingOpen: OpenWithFlags = (file, value) => {
    flags.push(value);
    return kernelOpen(file, value);
  };
  // A short budget: a new folder's first transaction waiting for its own lock would be refused.
  const journal = new FileBootstrapRequestJournal(directory, {
    lockWaitMs: 300,
    lock: lockDuringOpen(recordingOpen),
  });
  const before = openDescriptors();
  journal.writeLifecycle([]);
  journal.withRecoveryTransaction(() => {
    expect(lockIsFreeForAnotherProcess(directory)).toBe(false);
    expect(previousReleaseLocks(directory)).toBe(75);
  });
  expect(flags.length).toBeGreaterThan(0);
  expect(flags.every((value) => (value & O_EXLOCK) !== 0)).toBe(true);
  expect(flags.filter((value) => (value & constants.O_NONBLOCK) === 0)).toEqual([]);
  expect(openDescriptors()).toBe(before);
  expect(lockIsFreeForAnotherProcess(directory)).toBe(true);
  expect(previousReleaseLocks(directory)).toBe(0);
});

test("a writer on the macOS lock waits for another holder's release and refuses past its budget", async () => {
  const directory = journalDirectory();
  new FileBootstrapRequestJournal(directory).writeLifecycle([]);
  const released = path.join(directory, "released");
  await holdThenMark(directory, 300, released);
  new FileBootstrapRequestJournal(directory, {
    lockWaitMs: 20_000,
    lock: lockDuringOpen(kernelOpen),
  }).writeLifecycle([]);
  // The holder marks its release just before giving the lock up.
  expect(existsSync(released)).toBe(true);
  await holdLock(directory, 30_000);
  const refusing = new FileBootstrapRequestJournal(directory, {
    lockWaitMs: 300,
    lock: lockDuringOpen(kernelOpen),
  });
  const started = Date.now();
  expect(() => refusing.writeLifecycle([])).toThrow("storage is busy");
  expect(Date.now() - started).toBeGreaterThanOrEqual(300);
});

// A file system may grant a lock it does not enforce, and the flag is a number the kernel could
// ignore. Either opens the file unlocked; the journal must refuse with a message the owner can
// act on, run nothing and leave no descriptor open. An open that drops the flag reproduces
// exactly that on every platform.
test("a macOS lock that the open did not really take is refused", () => {
  const directory = journalDirectory();
  new FileBootstrapRequestJournal(directory).writeLifecycle([]);
  const journal = new FileBootstrapRequestJournal(directory, {
    lockWaitMs: 300,
    lock: lockDuringOpen((file, flags) => openSync(file, flags & ~O_EXLOCK)),
  });
  const before = openDescriptors();
  let ran = false;
  function markRan(): void {
    ran = true;
  }
  expect(() => journal.withRecoveryTransaction(markRan)).toThrow(
    `Bootstrap storage lock is not enforced for ${directory}. Nothing was changed.`,
  );
  expect(ran).toBe(false);
  expect(openDescriptors()).toBe(before);
  expect(lockIsFreeForAnotherProcess(directory)).toBe(true);
});

// Publishing a new lock file already holds its lock, so a new folder's first transaction locks
// once, not once to publish and again to lock the published file. Off macOS each lock is a
// helper start.
test("each transaction takes the platform lock once, including a new folder's first", () => {
  const directory = journalDirectory();
  const platformLock = counted(platformJournalLock());
  const journal = new FileBootstrapRequestJournal(directory, { lock: platformLock.lock });
  journal.writeLifecycle([]);
  journal.withRecoveryTransaction(() => {
    expect(lockIsFreeForAnotherProcess(directory)).toBe(false);
  });
  expect(platformLock.taken()).toBe(2);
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

// No lock file exists yet, so the two also race to publish it. Each update pauses between its
// read and its write, so without the lock the writers' updates would overlap and be lost.
test("two processes writing through the journal lose no update", async () => {
  const directory = journalDirectory();
  const counter = path.join(directory, "counter");
  writeFileSync(counter, "0", { mode: 0o600 });
  const rounds = 10;
  const writer = [
    `import { readFileSync, writeFileSync } from "node:fs";`,
    `const pause = new Int32Array(new SharedArrayBuffer(4));`,
    `for (let round = 0; round < ${rounds}; round += 1)`,
    `  journal.withRecoveryTransaction(() => {`,
    `    const current = Number(readFileSync(${JSON.stringify(counter)}, "utf8"));`,
    `    Atomics.wait(pause, 0, 0, 20);`,
    `    writeFileSync(${JSON.stringify(counter)}, String(current + 1));`,
    `  });`,
  ].join("\n");
  const writers = [journalProcess(directory, writer), journalProcess(directory, writer)];
  await Promise.all(writers.map(exited));
  expect(writers.map((child) => child.exitCode)).toEqual([0, 0]);
  expect(Number(readFileSync(counter, "utf8"))).toBe(2 * rounds);
}, 60_000);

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
