import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { type as osType } from "node:os";
import { performance } from "node:perf_hooks";

/**
 * Takes the exclusive flock on the open lock file at `file`, waiting up to `waitMs` while
 * another holder keeps it, and returns the descriptor that holds it. On return only that
 * descriptor is open: it either is the given one or has replaced it. On a throw the given
 * descriptor is still open and nothing else is. flock belongs to the open file description,
 * so closing the returned descriptor, including by process death, releases the lock.
 */
export type JournalLock = (descriptor: number, waitMs: number, file: string) => number;

/** Opens `file` with numeric flags: the macOS lock's only contact with the kernel. */
export type OpenWithFlags = (file: string, flags: number) => number;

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

/** Off macOS: a short Python helper takes the lock on the given descriptor. */
export const lockWithHelper: JournalLock = (descriptor, waitMs) => {
  // Python is already a native bootstrap dependency. Passing descriptor 3
  // shares its open file description, so the parent retains flock after the
  // helper exits. No service operation or credential enters this helper.
  // The helper polls with backoff up to the wait budget, then exits 75.
  execFileSync("/usr/bin/python3", ["-I", "-B", "-c", BOUNDED_FLOCK, String(waitMs / 1000)], {
    stdio: ["ignore", "ignore", "pipe", descriptor],
    timeout: waitMs + 5000,
  });
  return descriptor;
};

// macOS takes flock as part of open when asked with O_EXLOCK (<sys/fcntl.h>; Node does not
// export it). Linux ignores this bit, so only macOS may rely on it.
export const O_EXLOCK = 0x20;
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
function openLocked(open: OpenWithFlags, file: string, waitMs: number): number {
  const deadline = performance.now() + waitMs;
  let delay = 10;
  for (;;) {
    try {
      return open(file, LOCKED_OPEN);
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
function assertEnforced(open: OpenWithFlags, held: number, file: string): void {
  let second: number;
  try {
    second = open(file, LOCKED_OPEN);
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

/**
 * On macOS: the lock is taken during open, without starting a process. It is the same kernel
 * lock the helper takes, so releases that differ in this exclude each other. `open` is the
 * kernel's open(2) in production.
 */
export function lockDuringOpen(open: OpenWithFlags = openSync): JournalLock {
  return (descriptor, waitMs, file) => {
    const held = openLocked(open, file, waitMs);
    try {
      if (!isSameFile(held, descriptor)) throw new Error("The journal lock file was replaced");
      assertEnforced(open, held, file);
      closeSync(descriptor);
    } catch (error) {
      closeSync(held);
      throw error;
    }
    return held;
  };
}

function hostKernelPlatform(): NodeJS.Platform {
  // Kernel O_EXLOCK support belongs to Darwin's open(2); cross-platform tests may spoof
  // process.platform = "darwin" on Linux, where O_EXLOCK (0x20) is ignored by the kernel.
  if (osType() === "Darwin") return "darwin";
  return process.platform === "darwin" ? "linux" : process.platform;
}

/** The lock a journal uses unless one is injected: during open on macOS, the helper elsewhere. */
export function platformJournalLock(platform: NodeJS.Platform = hostKernelPlatform()): JournalLock {
  return platform === "darwin" ? lockDuringOpen() : lockWithHelper;
}
