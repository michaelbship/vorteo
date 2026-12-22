import { constants } from "node:fs";
import { lstat, open, opendir, readdir, realpath } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import { runGitCommand } from "../../utils/run-git-command.js";

// Git's "clean" leaves ignored files out, and removing a worktree deletes them for good. This
// finds out whether any of them would be lost. It throws when it cannot tell; the caller then
// keeps the worktree.

// Directories a tool fills and can fill again. Short on purpose: a name people also use for
// their own files (out, target, tmp, vendor) stays off it.
const GENERATED_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".expo",
  ".cache",
  "__pycache__",
  ".pytest_cache",
]);

const MAX_ENTRIES = 10_000;
const MAX_COMPARED_BYTES = 32 * 1024 * 1024;
const MAX_LIST_BYTES = 4 * 1024 * 1024;

export type WorktreeLoss = "dirty" | "ignored-files";

interface Comparison {
  worktree: string;
  /** The main checkout's real path; null when there is none to compare with. */
  mainCheckout: string | null;
  entriesLeft: number;
  bytesLeft: number;
}

/** What removing this worktree would lose, or null when everything in it can be had again. */
export async function findWorktreeLoss(input: {
  worktree: string;
  mainCheckout: string | null;
}): Promise<WorktreeLoss | null> {
  const worktree = await realpath(input.worktree);
  if ((await hasSubmoduleData(worktree)) || (await hasNestedRepository(worktree))) {
    // Git does not list the ignored files of a repository inside this one.
    return "ignored-files";
  }
  const comparison: Comparison = {
    worktree,
    mainCheckout: input.mainCheckout === null ? null : await realpath(input.mainCheckout),
    entriesLeft: MAX_ENTRIES,
    bytesLeft: MAX_COMPARED_BYTES,
  };
  for (const entry of await listStatus(worktree)) {
    if (!entry.startsWith("!! ")) {
      return "dirty";
    }
    const path = entry.slice("!! ".length);
    const lost = path.endsWith("/")
      ? await losesDirectory(path.slice(0, -1), comparison)
      : await losesFile(path, comparison);
    if (lost) {
      return "ignored-files";
    }
  }
  return null;
}

// Also makes sure Git speaks about this folder, not about a repository around it.
async function hasSubmoduleData(worktree: string): Promise<boolean> {
  const { stdout } = await runGitCommand(
    ["rev-parse", "--show-toplevel", "--git-path", "modules"],
    { cwd: worktree },
  );
  const [topLevel, modules, ...rest] = stdout.trimEnd().split(/\r?\n/);
  if (!topLevel || !modules || rest.length > 0 || (await realpath(topLevel)) !== worktree) {
    throw new Error("Git does not describe this folder as a worktree");
  }
  return (await lstatOrNull(resolve(worktree, modules))) !== null;
}

// A repository committed as a link: a submodule, or one that keeps its own .git and may exist
// nowhere else. The folder of a submodule that was never filled is empty.
async function hasNestedRepository(worktree: string): Promise<boolean> {
  const { stdout, truncated } = await runGitCommand(["ls-files", "--stage", "-z"], {
    cwd: worktree,
    envOverlay: { GIT_OPTIONAL_LOCKS: "0" },
  });
  if (truncated) {
    throw new Error("Git could not list every tracked file");
  }
  for (const entry of stdout.split("\0")) {
    if (!entry.startsWith("160000 ")) {
      continue;
    }
    const path = entry.slice(entry.indexOf("\t") + 1);
    if ((await readdir(join(worktree, path))).length > 0) {
      return true;
    }
  }
  return false;
}

// A directory is listed as one entry only when everything in it is ignored, so a directory that
// also holds tracked files is never taken for a generated one.
async function listStatus(worktree: string): Promise<string[]> {
  const { stdout, stderr, truncated } = await runGitCommand(
    ["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignored=traditional"],
    { cwd: worktree, envOverlay: { GIT_OPTIONAL_LOCKS: "0" }, maxOutputBytes: MAX_LIST_BYTES },
  );
  // Git reports a directory it cannot open on stderr and still succeeds.
  if (truncated || stderr.trim() !== "") {
    throw new Error("Git could not list every ignored file");
  }
  return stdout.split("\0").filter((entry) => entry !== "");
}

async function losesDirectory(path: string, comparison: Comparison): Promise<boolean> {
  const pending = [path];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (GENERATED_DIRECTORIES.has(current.slice(current.lastIndexOf("/") + 1))) {
      continue;
    }
    for await (const entry of await opendir(join(comparison.worktree, current))) {
      const child = `${current}/${entry.name}`;
      if (entry.isDirectory()) {
        countEntry(comparison);
        pending.push(child);
      } else if (await losesFile(child, comparison)) {
        return true;
      }
    }
  }
  return false;
}

async function losesFile(path: string, comparison: Comparison): Promise<boolean> {
  countEntry(comparison);
  const file = join(comparison.worktree, path);
  const stats = await lstat(file);
  // Removing a link leaves its target alone.
  if (stats.isSymbolicLink()) {
    return false;
  }
  if (!stats.isFile() || comparison.mainCheckout === null) {
    return true;
  }
  const copy = join(comparison.mainCheckout, path);
  const copyStats = await lstatOrNull(copy);
  if (!copyStats?.isFile() || copyStats.size !== stats.size) {
    return true;
  }
  // A copy reached through a link, or one inside the worktree itself, may go with the worktree.
  if ((await realpath(copy)) !== copy || copy.startsWith(comparison.worktree + sep)) {
    return true;
  }
  comparison.bytesLeft -= stats.size;
  if (comparison.bytesLeft < 0) {
    throw new Error("Too many ignored bytes to compare");
  }
  return !(await readRegularFile(file, stats.size)).equals(await readRegularFile(copy, stats.size));
}

function countEntry(comparison: Comparison): void {
  comparison.entriesLeft -= 1;
  if (comparison.entriesLeft < 0) {
    throw new Error("Too many ignored files to compare");
  }
}

// Never follows a link and never waits on a pipe swapped in after the check. A file that no
// longer has the size it was checked with is refused.
async function readRegularFile(path: string, size: number): Promise<Buffer> {
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size !== size) {
      throw new Error("An ignored file changed while it was compared");
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    ) {
      return null;
    }
    throw error;
  }
}
