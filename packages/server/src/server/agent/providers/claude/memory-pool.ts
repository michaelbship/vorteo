import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { MEMORY_POOL_NAME_PATTERN } from "@getpaseo/protocol/provider-config";
import { gitProcessEnv } from "../../../../utils/git-process-env.js";

const execute = promisify(execFile);

export type ClaudeMemoryPoolFailure = "outside-pools" | "no-daemon-home";

export class ClaudeMemoryPoolError extends Error {
  constructor(
    readonly pool: string,
    readonly cwd: string,
    readonly reason: ClaudeMemoryPoolFailure,
  ) {
    super(
      reason === "no-daemon-home"
        ? `Memory pool "${pool}" needs the daemon's home folder, which this Claude client was not given.`
        : `Memory pool "${pool}" has no folder for ${cwd} inside the daemon's memory pools.`,
    );
    this.name = "ClaudeMemoryPoolError";
  }
}

export interface ClaudeMemoryPoolLocation {
  paseoHome: string;
  pool: string;
  cwd: string;
}

// Claude's transcript encoder collapses punctuation and separators. Hash the full resolved
// root for pooled notes. The underscore keeps these keys disjoint from earlier draft folders.
export async function claudeMemoryPoolDirectory(input: ClaudeMemoryPoolLocation): Promise<string> {
  const pools = path.resolve(input.paseoHome, "memory-pools", "claude");
  const root = await claudeMemoryProjectRoot(input.cwd);
  if (!root || !MEMORY_POOL_NAME_PATTERN.test(input.pool)) {
    throw new ClaudeMemoryPoolError(input.pool, input.cwd, "outside-pools");
  }
  const project = `sha256_${createHash("sha256").update(root).digest("hex")}`;
  // Pool names are case-sensitive even on a case-insensitive volume.
  const pool = `pool_${Buffer.from(input.pool).toString("hex")}`;
  const directory = path.resolve(pools, pool, project);
  const isProjectInPool = path.dirname(path.dirname(directory)) === pools;
  if (!isProjectInPool) {
    throw new ClaudeMemoryPoolError(input.pool, input.cwd, "outside-pools");
  }
  return directory;
}

/**
 * The nearest checkout or bare repository owns the working folder. A confirmed linked
 * worktree uses its main checkout, or the common Git directory for a bare repository or
 * separately located metadata. Outside a repository, use the resolved working folder.
 * A submodule and its confirmed linked worktrees use the submodule's common Git directory.
 */
export async function claudeMemoryProjectRoot(cwd: string): Promise<string> {
  const start = await realpathIfPresent(cwd);
  if (start === null) return cwd;
  for (let folder = start; ; folder = path.dirname(folder)) {
    // `folder` is a real path, so this is the folder's own entry and not one reached by a link.
    const marker = path.join(folder, ".git");
    const kind = await markerKind(marker);
    if (kind === "directory" || kind === "link") return folder;
    if (kind === "file") return (await repositoryOfGitPointer(marker)) ?? folder;
    // A bare repository has no .git entry. Stop before an enclosing checkout claims it.
    if (await isBareRepository(folder)) return folder;
    if (path.dirname(folder) === folder) return start;
  }
}

async function isBareRepository(folder: string): Promise<boolean> {
  const headPath = path.join(folder, "HEAD");
  if ((await markerKind(headPath)) !== "file") return false;
  if ((await markerKind(path.join(folder, "objects"))) !== "directory") return false;
  if ((await markerKind(path.join(folder, "refs"))) !== "directory") return false;
  const head = await readIfPresent(headPath);
  if (head === null) return false;
  // Git requires a symbolic ref or a detached object ID in HEAD.
  return /^(?:ref: refs\/[^\s]+|[\da-f]{40}|[\da-f]{64})$/iu.test(head.trimEnd());
}

/**
 * A pointer alone cannot establish repository ownership. For a linked worktree, the common
 * directory must own the worktree record and that record must point back to this file. For a
 * primary checkout with external metadata, only its own core.worktree can confirm the checkout.
 * The caller accepts a regular file only, so a symlink cannot borrow another checkout's proof.
 */
async function repositoryOfGitPointer(marker: string): Promise<string | null> {
  const pointer = /^gitdir: (.+?)\r?\n?$/u.exec((await readIfPresent(marker)) ?? "")?.[1];
  if (pointer === undefined) return null;
  const checkout = path.dirname(marker);
  const gitDir = await realpathIfPresent(path.resolve(checkout, pointer));
  if (gitDir === null) return null;
  const [commonDir, backlink] = await Promise.all([
    readIfPresent(path.join(gitDir, "commondir")),
    readIfPresent(path.join(gitDir, "gitdir")),
  ]);
  if (commonDir === null && backlink === null) {
    const primary = await configuredCheckout(gitDir);
    return primary === checkout ? repositoryKey(gitDir) : null;
  }
  if (commonDir === null || backlink === null) return null;
  const [common, claimedBy] = await Promise.all([
    realpathIfPresent(path.resolve(gitDir, commonDir.trim())),
    realpathIfPresent(path.resolve(gitDir, backlink.trim())),
  ]);
  if (common === null || claimedBy !== marker) return null;
  if (path.dirname(gitDir) !== path.join(common, "worktrees")) return null;
  return repositoryKey(common);
}

function repositoryKey(commonDir: string): string {
  return path.basename(commonDir) === ".git" ? path.dirname(commonDir) : commonDir;
}

async function configuredCheckout(gitDir: string): Promise<string | null> {
  // Read only this metadata directory's config. Includes could source another repository.
  const config = path.join(gitDir, "config");
  if ((await markerKind(config)) !== "file") return null;
  try {
    const { stdout } = await execute(
      "git",
      ["config", "--no-includes", "--file", config, "--null", "--get", "core.worktree"],
      {
        timeout: 5_000,
        maxBuffer: 8192,
        windowsHide: true,
        env: await gitProcessEnv({ cwd: gitDir }),
      },
    );
    const worktree = stdout.endsWith("\0") ? stdout.slice(0, -1) : "";
    return worktree ? await realpathIfPresent(path.resolve(gitDir, worktree)) : null;
  } catch {
    // A missing key, failed probe or unreadable config provides no confirmation.
    return null;
  }
}

/**
 * What a folder's `.git` entry is, without following it: a link is reported as a link when its
 * target exists, and is never read as a worktree's file. Null when the entry is missing, is a
 * link to nothing, is something else, or cannot be read.
 */
async function markerKind(marker: string): Promise<"directory" | "file" | "link" | null> {
  try {
    const stats = await lstat(marker);
    if (stats.isSymbolicLink()) {
      await stat(marker);
      return "link";
    }
    if (stats.isDirectory()) return "directory";
    return stats.isFile() ? "file" : null;
  } catch {
    return null;
  }
}

async function readIfPresent(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

async function realpathIfPresent(target: string): Promise<string | null> {
  try {
    return await realpath(target);
  } catch {
    return null;
  }
}
