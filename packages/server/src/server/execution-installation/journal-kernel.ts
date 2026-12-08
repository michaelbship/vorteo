import { execFileSync } from "node:child_process";
import { closeSync, fsyncSync } from "node:fs";

/**
 * The kernel steps every journal transaction pays for: the lock that excludes other processes
 * and the flush to stable storage. Production always runs `realJournalKernel`. A suite that
 * proves journal policy inside one process may substitute a stand-in that ignores other
 * processes' locks and does not flush. A test whose meaning depends on another process or on a
 * flush must run on the real one.
 */
export interface JournalKernel {
  /** Takes the exclusive lock on an open lock file, waiting up to `waitMs`. Throws while it stays held. */
  lock(descriptor: number, waitMs: number): void;
  /** Closes a descriptor that may hold the lock, which releases it. */
  close(descriptor: number): void;
  /** Forces a file or directory to stable storage. */
  sync(descriptor: number): void;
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

export const realJournalKernel: JournalKernel = Object.freeze({
  lock(descriptor: number, waitMs: number): void {
    // Python is already a native bootstrap dependency. Passing descriptor 3
    // shares its open file description, so the parent retains flock after the
    // helper exits. No service operation or credential enters this helper.
    // The helper polls with backoff up to the wait budget, then exits 75.
    execFileSync("/usr/bin/python3", ["-I", "-B", "-c", BOUNDED_FLOCK, String(waitMs / 1000)], {
      stdio: ["ignore", "ignore", "pipe", descriptor],
      timeout: waitMs + 5000,
    });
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
