import { closeSync, fstatSync } from "node:fs";
import { afterAll, beforeAll } from "vitest";
import { substituteJournalKernel, type JournalKernel } from "../journal-kernel.js";

/**
 * A journal kernel for suites that prove journal policy inside one process. The real lock asks
 * the kernel, through a helper process off macOS, and the real flush waits for the drive on
 * every transaction. This stand-in
 * ignores locks held by other processes and does not flush. It keeps one holder per lock file,
 * release on close, and failure on a descriptor that is not open. Do not use it for a test that
 * needs another process to be excluded or a flush to happen or fail.
 */
export function createInProcessJournalKernel(): JournalKernel {
  // Lock file identity to the descriptor holding it, as flock ties a lock to one open file.
  const holders = new Map<string, number>();
  return {
    lock(descriptor) {
      const stat = fstatSync(descriptor);
      const lockFile = `${stat.dev}:${stat.ino}`;
      const holder = holders.get(lockFile);
      // Nothing can release during a synchronous wait, so the helper's wait would end in refusal.
      if (holder !== undefined && holder !== descriptor) throw new Error("Journal lock is held");
      holders.set(lockFile, descriptor);
      return descriptor;
    },
    close(descriptor) {
      for (const [lockFile, holder] of holders) if (holder === descriptor) holders.delete(lockFile);
      closeSync(descriptor);
    },
    sync(descriptor) {
      fstatSync(descriptor);
    },
  };
}

/** Runs every test of the calling file on the in-process kernel. */
export function runOnInProcessJournalKernel(): void {
  let restore: (() => void) | undefined;
  beforeAll(() => {
    restore = substituteJournalKernel(createInProcessJournalKernel());
  });
  afterAll(() => restore?.());
}
