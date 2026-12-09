import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, fsyncSync, openSync } from "node:fs";
import { performance } from "node:perf_hooks";

/**
 * The kernel steps every journal transaction pays for: the lock that excludes other processes
 * and the flush to stable storage. Production always runs `realJournalKernel`. A suite that
 * proves journal policy inside one process may substitute a stand-in that ignores other
 * processes' locks and does not flush. A test whose meaning depends on another process or on a
 * flush must run on the real one.
 */
export interface JournalKernel {
  /**
   * Takes the exclusive lock on the open lock file at `file`, waiting up to `waitMs` while
   * another holder keeps it, and returns the descriptor that holds it. On return only that
   * descriptor is open: it either is the given one or has replaced it. On a throw the given
   * descriptor is still open and nothing else is.
   */
  lock(descriptor: number, waitMs: number, file: string): number;
  /** Closes a descriptor that may hold the lock, which releases it. */
  close(descriptor: number): void;
  /** Forces a file or directory to stable storage. */
  sync(descriptor: number): void;
}

/** The lock was granted without being taken, so nothing would exclude another writer. */
export class JournalLockUnenforced extends Error {
  constructor(readonly file: string) {
    super(`The journal lock on ${file} is not enforced`);
    this.name = "JournalLockUnenforced";
  }
}

const BOUNDED_FLOCK = [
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

function lockWithHelper(descriptor: number, waitMs: number): number {
  // Python is already a native bootstrap dependency. Passing descriptor 3
  // shares its open file description, so the parent retains flock after the
  // helper exits. No service operation or credential enters this helper.
  // The helper polls with backoff up to the wait budget, then exits 75.
  execFileSync("/usr/bin/python3", ["-I", "-B", "-c", BOUNDED_FLOCK, String(waitMs / 1000)], {
    stdio: ["ignore", "ignore", "pipe", descriptor],
    timeout: waitMs + 5000,
  });
  return descriptor;
}

// macOS takes flock as part of open when asked with O_EXLOCK (<sys/fcntl.h>; Node does not
// export it). Linux ignores this bit, so only macOS may rely on it.
const O_EXLOCK = 0x20;
// The flags of every open that asks for the lock. It must stay non-blocking: a blocking open
// against a lock this process already holds never returns. No other open may carry O_EXLOCK.
const LOCKED_OPEN = constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_EXLOCK;

const pause = new Int32Array(new SharedArrayBuffer(4));

function isHeldElsewhere(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EAGAIN";
}

function isSameFile(first: number, second: number): boolean {
  const one = fstatSync(first);
  const other = fstatSync(second);
  return one.dev === other.dev && one.ino === other.ino;
}

/** Opens the lock file holding its lock. Waits on the helper's schedule, without yielding, and
 * only while another holder keeps the lock; any other failure is final at once. */
function openLocked(file: string, waitMs: number): number {
  const deadline = performance.now() + waitMs;
  let delay = 10;
  for (;;) {
    try {
      return openSync(file, LOCKED_OPEN);
    } catch (error) {
      if (!isHeldElsewhere(error) || performance.now() >= deadline) throw error;
    }
    Atomics.wait(pause, 0, 0, delay);
    delay = Math.min(delay * 2, 250);
  }
}

/** While `held` holds the lock, a second locked open must be refused. One that succeeds on the
 * same file proves the first took no lock: the flag was ignored, or the file system grants
 * locks it does not enforce. */
function assertEnforced(held: number, file: string): void {
  let second: number;
  try {
    second = openSync(file, LOCKED_OPEN);
  } catch (error) {
    if (isHeldElsewhere(error)) return;
    throw error;
  }
  try {
    if (!isSameFile(held, second)) throw new Error("The journal lock file was replaced");
    throw new JournalLockUnenforced(file);
  } finally {
    closeSync(second);
  }
}

function lockDuringOpen(descriptor: number, waitMs: number, file: string): number {
  const held = openLocked(file, waitMs);
  try {
    if (!isSameFile(held, descriptor)) throw new Error("The journal lock file was replaced");
    assertEnforced(held, file);
    closeSync(descriptor);
  } catch (error) {
    closeSync(held);
    throw error;
  }
  return held;
}

export const realJournalKernel: JournalKernel = Object.freeze({
  lock(descriptor: number, waitMs: number, file: string): number {
    if (process.platform === "darwin") return lockDuringOpen(descriptor, waitMs, file);
    return lockWithHelper(descriptor, waitMs);
  },
  // flock belongs to the open file description. Closing it, including by
  // process death, releases the lock.
  close(descriptor: number): void {
    closeSync(descriptor);
  },
  sync(descriptor: number): void {
    fsyncSync(descriptor);
  },
});

let current: JournalKernel = realJournalKernel;

export function journalKernel(): JournalKernel {
  return current;
}

/**
 * Test runs only: replaces the kernel until the returned function is called. A daemon never
 * runs under the test runner, so it cannot lose its lock or its flush this way.
 */
export function substituteJournalKernel(kernel: JournalKernel): () => void {
  if (process.env.VITEST !== "true")
    throw new Error("The journal kernel can only be substituted in a test run");
  if (current !== realJournalKernel) throw new Error("The journal kernel is already substituted");
  current = kernel;
  return () => {
    current = realJournalKernel;
  };
}
