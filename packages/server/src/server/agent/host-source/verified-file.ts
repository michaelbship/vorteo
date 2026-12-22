import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";

/**
 * Opening files in a folder Vorteo does not control. Every file is checked
 * with `lstat`, opened without following a link and without blocking, checked again on the
 * descriptor, and its folder is checked by real path and by device and inode down from the
 * searched folder. Everything after that reads through the descriptor; nothing is reopened by
 * path and nothing is kept between requests.
 */

export interface FileIdentity {
  dev: bigint;
  ino: bigint;
}

/** A folder that is searched: its real path, and its identity when the place was resolved. */
export interface SearchedFolder extends FileIdentity {
  real: string;
}

/** Why a file was skipped. Counted, never named. */
export type SkipReason = "link" | "not-a-file" | "hard-link" | "moved" | "unreadable";

export interface VerifiedFile extends FileIdentity {
  handle: FileHandle;
  size: number;
  mtimeMs: number;
}

export type VerifiedOpen = { file: VerifiedFile } | { skipped: SkipReason };

// A missing or unreadable entry, or a link met with O_NOFOLLOW, is a skip; anything else is a fault.
const SKIPPED_ERRORS = new Map<string, SkipReason>([
  ["ENOENT", "moved"],
  ["ENOTDIR", "moved"],
  ["ELOOP", "link"],
  ["EMLINK", "link"],
  ["EACCES", "unreadable"],
  ["EPERM", "unreadable"],
]);

export function skipReasonOf(error: unknown): SkipReason | null {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code ? (SKIPPED_ERRORS.get(code) ?? null) : null;
}

export function sameIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function identityOf(stats: BigIntStats): FileIdentity {
  return { dev: stats.dev, ino: stats.ino };
}

/** The searched folder, when it is a real folder and not a link. */
export async function searchedFolder(real: string): Promise<SearchedFolder | null> {
  try {
    const stats = await lstat(real, { bigint: true });
    if (!stats.isDirectory() || (await realpath(real)) !== real) return null;
    return { real, ...identityOf(stats) };
  } catch (error) {
    if (skipReasonOf(error)) return null;
    throw error;
  }
}

/**
 * The identities of the folders below `root` named by `folders`, each a real folder and not a
 * link, or the reason one is not.
 */
async function folderChain(
  root: SearchedFolder,
  folders: readonly string[],
): Promise<FileIdentity[] | SkipReason> {
  const top = await lstat(root.real, { bigint: true });
  if (!top.isDirectory() || !sameIdentity(identityOf(top), root)) return "moved";
  const chain: FileIdentity[] = [];
  let current = root.real;
  for (const name of folders) {
    current = path.join(current, name);
    const stats = await lstat(current, { bigint: true });
    if (stats.isSymbolicLink()) return "link";
    if (!stats.isDirectory()) return "not-a-file";
    chain.push(identityOf(stats));
  }
  return chain;
}

function fileProblem(stats: BigIntStats): SkipReason | null {
  if (stats.isSymbolicLink()) return "link";
  if (!stats.isFile()) return "not-a-file";
  return stats.nlink === 1n ? null : "hard-link";
}

async function confirmFolder(
  root: SearchedFolder,
  folders: readonly string[],
  chain: readonly FileIdentity[],
): Promise<boolean> {
  const parent = path.join(root.real, ...folders);
  if ((await realpath(parent)) !== parent) return false;
  const again = await folderChain(root, folders);
  return (
    typeof again !== "string" && again.every((identity, i) => sameIdentity(identity, chain[i]!))
  );
}

/**
 * Opens `names` (folders, then the file) below the searched folder by the sequence in 5.1. When
 * `expected` is given, each folder must still be the one seen then, by device and inode. The
 * caller closes the returned handle.
 */
export async function openVerified(
  root: SearchedFolder,
  names: readonly string[],
  expected?: readonly FileIdentity[],
): Promise<VerifiedOpen> {
  const folders = names.slice(0, -1);
  const target = path.join(root.real, ...names);
  let handle: FileHandle | null = null;
  try {
    const chain = await folderChain(root, folders);
    if (typeof chain === "string") return { skipped: chain };
    if (
      expected &&
      !expected.every((identity, i) => chain[i] && sameIdentity(identity, chain[i]))
    ) {
      return { skipped: "moved" };
    }
    const before = await lstat(target, { bigint: true });
    const beforeProblem = fileProblem(before);
    if (beforeProblem) return { skipped: beforeProblem };
    handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const after = await handle.stat({ bigint: true });
    const problem = fileProblem(after) ?? (after.size === before.size ? null : "moved");
    if (problem || !sameIdentity(identityOf(after), identityOf(before))) {
      return { skipped: problem ?? "moved" };
    }
    if (!(await confirmFolder(root, folders, chain))) return { skipped: "moved" };
    const file = {
      handle,
      ...identityOf(after),
      size: Number(after.size),
      mtimeMs: Number(after.mtimeMs),
    };
    handle = null;
    return { file };
  } catch (error) {
    const skipped = skipReasonOf(error);
    if (skipped) return { skipped };
    throw error;
  } finally {
    await handle?.close();
  }
}

/** Reads `length` bytes at `position` through the descriptor, or fewer at the end of the file. */
export async function readAt(
  file: VerifiedFile,
  position: number,
  length: number,
): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}
