import { realpath } from "node:fs/promises";
import path from "node:path";
import { runWithHardenedGitEnv } from "../../utils/git-process-env.js";
import { isPaseoOwnedWorktreeCwd } from "../../utils/worktree.js";
import { projectDirNameFromCwd } from "../agent/agent-storage.js";

const CONTAINER_LOCAL_PREFIXES = ["/workspace", "/home/paseo/projects", "/home/paseo"] as const;

export function isContainerLocalPath(rawPath: string): boolean {
  if (!rawPath.startsWith("/") || rawPath.includes("\0")) return false;
  const normalized = path.posix.normalize(rawPath);
  return CONTAINER_LOCAL_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

/**
 * Resolves `rawPath` through `fs.realpath`. When the leaf or tail directories do not yet exist,
 * resolves the deepest existing ancestor via `realpath` and reattaches the normalized tail so
 * symlink escapes in any existing ancestor are caught.
 */
export async function resolvePathPreservingMissingTail(rawPath: string): Promise<string> {
  const normalized = path.resolve(rawPath);
  try {
    return await realpath(normalized);
  } catch {
    // Walk up until we find an existing ancestor to resolve symlinks on.
  }
  const tail: string[] = [];
  let cursor = normalized;
  while (true) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return normalized;
    }
    tail.unshift(path.basename(cursor));
    cursor = parent;
    try {
      const resolvedAncestor = await realpath(cursor);
      return path.join(resolvedAncestor, ...tail);
    } catch {
      // Keep walking up.
    }
  }
}

export function isPathWithinRealRoot(candidateReal: string, rootReal: string): boolean {
  const rel = path.relative(rootReal, candidateReal);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function hasWorktreeNamespaceSegment(resolvedPath: string): boolean {
  const normalized = resolvedPath.split(path.sep).join("/");
  return (
    normalized.includes("/.vorteo/worktrees/") ||
    normalized.endsWith("/.vorteo/worktrees") ||
    normalized.includes("/.paseo/worktrees/") ||
    normalized.endsWith("/.paseo/worktrees")
  );
}

export function isUnderWorktreeRoot(input: {
  candidateReal: string;
  projectsRootReal?: string;
  hostPaseoHomeReal?: string;
}): boolean {
  if (hasWorktreeNamespaceSegment(input.candidateReal)) return true;
  if (input.projectsRootReal) {
    if (isPathWithinRealRoot(input.candidateReal, path.join(input.projectsRootReal, ".vorteo"))) {
      return true;
    }
    if (isPathWithinRealRoot(input.candidateReal, path.join(input.projectsRootReal, ".paseo"))) {
      return true;
    }
  }
  if (input.hostPaseoHomeReal) {
    if (
      isPathWithinRealRoot(input.candidateReal, path.join(input.hostPaseoHomeReal, "worktrees"))
    ) {
      return true;
    }
  }
  return false;
}

export interface ImportedPathValidationContext {
  recoverLegacyHistory?: boolean;
  checkedWorktrees: Set<string>;
  projectsRoot?: string;
  projectsRootReal?: string;
  hostPaseoHome: string;
  hostPaseoHomeReal?: string;
}

export async function createImportedPathValidationContext(input: {
  projectsRoot?: string;
  hostPaseoHome: string;
}): Promise<ImportedPathValidationContext> {
  const [projectsRootReal, hostPaseoHomeReal] = await Promise.all([
    input.projectsRoot
      ? resolvePathPreservingMissingTail(input.projectsRoot)
      : Promise.resolve(undefined),
    resolvePathPreservingMissingTail(input.hostPaseoHome),
  ]);
  return {
    checkedWorktrees: new Set(),
    projectsRoot: input.projectsRoot,
    projectsRootReal,
    hostPaseoHome: input.hostPaseoHome,
    hostPaseoHomeReal,
  };
}

export type ImportedPathValidationResult =
  | { ok: true; value: string; resolvedPath: string; remapped: boolean; unremapped?: boolean }
  | { ok: false; reason: string; unavailable?: boolean };

/**
 * Remaps container-local paths to `projectsRoot` when available, then enforces realpath
 * containment inside `projectsRoot`, blocks every Vorteo/Paseo worktrees namespace, and
 * rejects any path that `isPaseoOwnedWorktreeCwd` identifies as an existing owned worktree.
 */
export async function validateImportedHostPath(input: {
  rawPath: string;
  field: string;
  context: ImportedPathValidationContext;
  remapPath?: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  deadlineMs?: number;
}): Promise<ImportedPathValidationResult> {
  if (!input.rawPath || input.rawPath.includes("\0")) {
    return { ok: false, reason: `invalid ${input.field}` };
  }
  // B2: Reject every non-absolute path (e.g. "../../..", "~/.ssh", "C:\\x") at both stage and apply.
  if (!input.rawPath.startsWith("/")) {
    return { ok: false, reason: `non-absolute ${input.field} (${input.rawPath})` };
  }
  const mapped = input.remapPath
    ? input.remapPath(input.rawPath, input.context.projectsRoot)
    : { cwd: input.rawPath, remapped: false };

  if (!mapped.cwd.startsWith("/")) {
    return { ok: false, reason: `non-absolute ${input.field} (${input.rawPath})` };
  }

  if (!input.context.projectsRoot || !input.context.projectsRootReal) {
    if (isContainerLocalPath(input.rawPath)) {
      if (hasWorktreeNamespaceSegment(path.posix.normalize(input.rawPath))) {
        return {
          ok: false,
          reason: `${input.field} (${input.rawPath}) sits inside a worktrees directory`,
        };
      }
      return {
        ok: true,
        value: input.rawPath,
        resolvedPath: path.posix.normalize(input.rawPath),
        remapped: false,
        unremapped: true,
      };
    }
    return {
      ok: false,
      reason: `non-container absolute ${input.field} (${input.rawPath})`,
    };
  }

  const candidateReal = await resolvePathPreservingMissingTail(mapped.cwd);
  if (!isPathWithinRealRoot(candidateReal, input.context.projectsRootReal)) {
    return {
      ok: false,
      unavailable: true,
      reason: `${input.field} (${input.rawPath}) escapes configured projects root`,
    };
  }
  if (
    isUnderWorktreeRoot({
      candidateReal,
      projectsRootReal: input.context.projectsRootReal,
      hostPaseoHomeReal: input.context.hostPaseoHomeReal,
    })
  ) {
    return {
      ok: false,
      unavailable: true,
      reason: `${input.field} (${input.rawPath}) points into a Vorteo worktrees directory`,
    };
  }
  if (input.deadlineMs !== undefined && Date.now() > input.deadlineMs) {
    return { ok: false, reason: "startup import time budget exceeded" };
  }
  // Hundreds of conversations can share a checkout. Recheck containment on every
  // path, but probe Git once per real folder within this single stage or startup.
  if (!input.context.checkedWorktrees.has(candidateReal)) {
    const worktreesRoot = path.join(input.context.projectsRootReal, ".vorteo", "worktrees");
    let ownership: { allowed: boolean };
    try {
      ownership = await runWithHardenedGitEnv(() =>
        isPaseoOwnedWorktreeCwd(candidateReal, {
          paseoHome: input.context.hostPaseoHome,
          worktreesRoot,
        }),
      );
    } catch (err) {
      return {
        ok: false,
        reason: `unable to verify worktree ownership for ${input.field} (${input.rawPath}): ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (ownership.allowed) {
      return {
        ok: false,
        unavailable: true,
        reason: `${input.field} (${input.rawPath}) points at an existing Vorteo-owned worktree`,
      };
    }

    input.context.checkedWorktrees.add(candidateReal);
  }
  return {
    ok: true,
    value: mapped.remapped ? mapped.cwd : path.resolve(mapped.cwd),
    resolvedPath: candidateReal,
    remapped: mapped.remapped,
  };
}

/** Where a legacy Dev daemon keeps its own system runners' working directories. */
const DEV_SYSTEM_RUNNERS_ROOT = "/home/paseo/.paseo/system/runners";
/** Storage directories those working directories map to, to avoid reading every agent record. */
const DEV_SYSTEM_RUNNER_STORAGE_PREFIX = `${projectDirNameFromCwd(DEV_SYSTEM_RUNNERS_ROOT)}-`;

/** True when an agents-bucket path could hold a Dev system runner's record and is worth reading. */
export function mayBeDevSystemRunnerAgentRecord(relPath: string): boolean {
  const parts = relPath.split("/");
  return (
    parts.length === 3 &&
    parts[0] === "agents" &&
    parts[1]!.startsWith(DEV_SYSTEM_RUNNER_STORAGE_PREFIX)
  );
}

/**
 * Whether an agents-bucket record belongs to the legacy Dev daemon's own system runner. Such a
 * record is never the owner's conversation and is never imported, and the daemon rewrites it
 * moments after every start, so the move skips it and the source digest leaves it out.
 *
 * Decided by the record itself, not by a path that only looks alike: its working directory must
 * be strictly inside the container's system runners directory, and the record must be stored in
 * the directory that working directory maps to. A conversation of the owner's whose path merely
 * resembles that one fails either test, stays in the digest and is handled like any other. The
 * one predicate serves the scan, the move and the cutover count, so they cannot disagree.
 */
export function isDevSystemRunnerAgentRecord(relPath: string, raw: Buffer): boolean {
  if (!mayBeDevSystemRunnerAgentRecord(relPath)) return false;
  let cwd: unknown;
  try {
    cwd = (JSON.parse(raw.toString("utf8")) as { cwd?: unknown }).cwd;
  } catch {
    return false;
  }
  if (typeof cwd !== "string" || !cwd.startsWith("/")) return false;
  const normalized = path.posix.normalize(cwd).replace(/\/+$/, "");
  if (!normalized.startsWith(`${DEV_SYSTEM_RUNNERS_ROOT}/`)) return false;
  return relPath.split("/")[1] === projectDirNameFromCwd(normalized);
}
