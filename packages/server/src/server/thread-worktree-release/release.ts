import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { Logger } from "pino";

import type { StoredAgentRecord } from "../agent/agent-storage.js";
import type { AutoArchiveArchiveOptions } from "../auto-archive-on-merge/archive-if-safe.js";
import {
  archiveByScope,
  type ActiveWorkspaceRef,
  killTerminalsForWorkspace,
  WorkspaceNotEmptyError,
} from "../workspace-archive-service.js";
import type { WorkspaceGitRuntimeSnapshot } from "../workspace-git-service.js";
import { isPaseoOwnedWorktreeCwd } from "../../utils/worktree.js";

// When the last unarchived thread working inside a Vorteo-made worktree is
// archived, and the worktree's changes are committed and pushed, archive the
// worktree's record through the existing archive path. Every check refuses by
// default: anything unknown, unreadable or unexpected keeps the worktree.

export type KeptReason =
  | "feature-off"
  | "not-found"
  | "not-worktree"
  | "protected"
  | "factory"
  | "not-vorteo-made"
  | "thread-inside"
  | "git-unreadable"
  | "dirty"
  | "not-pushed"
  | "archive-failed"
  | "check-failed"
  | "no-lock";

export type ReleaseOutcome = { kind: "released" } | { kind: "kept"; reason: KeptReason };

export interface ReleaseOptions extends AutoArchiveArchiveOptions {
  threadFoldersEnabled?: () => boolean;
}

export interface ReleaseDependencies {
  archiveByScope: typeof archiveByScope;
  isPaseoOwnedWorktreeCwd: typeof isPaseoOwnedWorktreeCwd;
  killTerminalsForWorkspace: typeof killTerminalsForWorkspace;
  realpath: (path: string) => Promise<string>;
}

const defaultDependencies: ReleaseDependencies = {
  archiveByScope,
  isPaseoOwnedWorktreeCwd,
  killTerminalsForWorkspace,
  realpath: (path) => realpath(path),
};

const REQUEST_ID = "last-thread-archived";

function isSameOrInside(child: string, parent: string): boolean {
  const resolvedChild = resolve(child);
  const resolvedParent = resolve(parent);
  return resolvedChild === resolvedParent || resolvedChild.startsWith(resolvedParent + sep);
}

export function worksInside(
  record: Pick<StoredAgentRecord, "cwd" | "workspaceId" | "archivedAt" | "internal">,
  worktree: { workspaceId: string; cwd: string },
): boolean {
  if (record.archivedAt || record.internal === true) {
    return false;
  }
  if (record.workspaceId !== undefined && record.workspaceId === worktree.workspaceId) {
    return true;
  }
  return isSameOrInside(record.cwd, worktree.cwd);
}

export type WorktreeRecordCheck =
  | { kind: "ok"; workspace: ActiveWorkspaceRef }
  | { kind: "kept"; reason: "not-found" | "not-worktree" | "protected" | "factory" };

// The record checks the release and the merged pull request rule share: an active worktree
// record that is not protected and not held by a Factory.
export async function checkWorktreeRecord(
  options: Pick<
    AutoArchiveArchiveOptions,
    "listActiveWorkspaces" | "listRetainedFactoryWorkspaces"
  >,
  workspaceId: string,
): Promise<WorktreeRecordCheck> {
  const workspace = (await options.listActiveWorkspaces()).find(
    (candidate) => candidate.workspaceId === workspaceId,
  );
  if (!workspace) {
    return { kind: "kept", reason: "not-found" };
  }
  if (workspace.kind !== "worktree") {
    return { kind: "kept", reason: "not-worktree" };
  }
  if (workspace.protected === true) {
    return { kind: "kept", reason: "protected" };
  }
  if (options.listRetainedFactoryWorkspaces) {
    const retained = await options.listRetainedFactoryWorkspaces();
    if (
      retained.some(
        (candidate) => candidate.workspaceId === workspaceId || candidate.cwd === workspace.cwd,
      )
    ) {
      return { kind: "kept", reason: "factory" };
    }
  }
  return { kind: "ok", workspace };
}

// The release's own test: by record, by path, then by real path, so a folder reached through a
// symbolic link counts. A path that cannot be resolved counts as inside, which keeps the worktree.
async function threadsInside(
  options: Pick<ReleaseOptions, "agentStorage">,
  workspace: { workspaceId: string; cwd: string },
  realpathOf: ReleaseDependencies["realpath"],
): Promise<string[]> {
  const records = await options.agentStorage.list();
  let realWorktree: string | null;
  try {
    realWorktree = await realpathOf(workspace.cwd);
  } catch {
    realWorktree = null;
  }
  const inside: string[] = [];
  for (const record of records) {
    if (await worksInsideByRealPath(record, workspace, realWorktree, realpathOf)) {
      inside.push(record.id);
    }
  }
  return inside;
}

async function worksInsideByRealPath(
  record: StoredAgentRecord,
  workspace: { workspaceId: string; cwd: string },
  realWorktree: string | null,
  realpathOf: ReleaseDependencies["realpath"],
): Promise<boolean> {
  if (record.archivedAt || record.internal === true) {
    return false;
  }
  if (worksInside(record, workspace) || realWorktree === null) {
    return true;
  }
  try {
    return isSameOrInside(await realpathOf(record.cwd), realWorktree);
  } catch {
    return true;
  }
}

function kept(reason: KeptReason, context: { workspaceId: string; log: Logger }): ReleaseOutcome {
  if (reason !== "feature-off" && reason !== "not-worktree") {
    context.log.debug({ workspaceId: context.workspaceId, reason }, "Worktree kept");
  }
  return { kind: "kept", reason };
}

export async function releaseWorktreeIfUnused(input: {
  workspaceId: string;
  options: ReleaseOptions;
  log: Logger;
  deps?: ReleaseDependencies;
}): Promise<ReleaseOutcome> {
  const { workspaceId, log } = input;
  try {
    return await checkAndRelease(input);
  } catch (error) {
    log.warn({ err: error, workspaceId }, "Worktree kept: a check after the last thread failed");
    return kept("check-failed", { workspaceId, log });
  }
}

async function checkAndRelease(input: {
  workspaceId: string;
  options: ReleaseOptions;
  log: Logger;
  deps?: ReleaseDependencies;
}): Promise<ReleaseOutcome> {
  const { workspaceId, options, log } = input;
  const deps = input.deps ?? defaultDependencies;
  const context = { workspaceId, log };

  if (options.threadFoldersEnabled?.() !== true) {
    return kept("feature-off", context);
  }
  // The last "no thread inside" check runs under the record's lifecycle lock; refuse without one.
  if (!options.workspaceLock) {
    return kept("no-lock", context);
  }

  const recordCheck = await checkWorktreeRecord(options, workspaceId);
  if (recordCheck.kind === "kept") {
    return kept(recordCheck.reason, context);
  }
  const { workspace } = recordCheck;

  const ownership = await deps.isPaseoOwnedWorktreeCwd(workspace.cwd, {
    paseoHome: options.paseoHome,
    worktreesRoot: options.paseoWorktreesBaseRoot,
  });
  if (ownership.allowed !== true) {
    return kept("not-vorteo-made", context);
  }

  if ((await threadsInside(options, workspace, deps.realpath)).length > 0) {
    return kept("thread-inside", context);
  }

  let snapshot: WorkspaceGitRuntimeSnapshot | null | undefined;
  try {
    snapshot = await options.workspaceGitService.getSnapshot(workspace.cwd, {
      force: true,
      afterInFlight: true,
      reason: REQUEST_ID,
    });
  } catch {
    return kept("git-unreadable", context);
  }
  if (!snapshot) {
    return kept("git-unreadable", context);
  }
  if (snapshot.git.isDirty !== false) {
    return kept("dirty", context);
  }
  if (snapshot.git.aheadOfOrigin !== 0) {
    return kept("not-pushed", context);
  }

  // A thread may have started while git was read.
  if ((await threadsInside(options, workspace, deps.realpath)).length > 0) {
    return kept("thread-inside", context);
  }

  return archiveWorktree({ workspace, options, log, deps });
}

async function archiveWorktree(input: {
  workspace: ActiveWorkspaceRef;
  options: ReleaseOptions;
  log: Logger;
  deps: ReleaseDependencies;
}): Promise<ReleaseOutcome> {
  const { workspace, options, log, deps } = input;
  const { workspaceId, cwd } = workspace;
  try {
    await deps.archiveByScope(
      {
        paseoHome: options.paseoHome,
        paseoWorktreesBaseRoot: options.paseoWorktreesBaseRoot,
        github: options.github,
        workspaceGitService: options.workspaceGitService,
        agentManager: options.agentManager,
        agentStorage: options.agentStorage,
        findWorkspaceIdForCwd: options.findWorkspaceIdForCwd,
        listActiveWorkspaces: options.listActiveWorkspaces,
        listRetainedFactoryWorkspaces: options.listRetainedFactoryWorkspaces,
        archiveWorkspaceRecord: (workspaceIdToArchive) =>
          options.archiveWorkspaceRecord(workspaceIdToArchive),
        emitWorkspaceUpdatesForWorkspaceIds: options.emitWorkspaceUpdatesForWorkspaceIds,
        markWorkspaceArchiving: options.markWorkspaceArchiving,
        clearWorkspaceArchiving: options.clearWorkspaceArchiving,
        killTerminalsForWorkspace: (workspaceIdToKill) =>
          deps.killTerminalsForWorkspace(
            {
              terminalManager: options.terminalManager,
              sessionLogger: log,
            },
            workspaceIdToKill,
          ),
        workspaceLock: options.workspaceLock,
        sessionLogger: log,
      },
      {
        scope: { kind: "workspace", workspaceId },
        requestId: REQUEST_ID,
        // Runs under the record's lifecycle lock, immediately before teardown.
        assertNoThreads: async () => {
          const inside = await threadsInside(options, workspace, deps.realpath);
          if (inside.length > 0) {
            throw new WorkspaceNotEmptyError(workspaceId, inside);
          }
        },
      },
    );
  } catch (error) {
    if (error instanceof WorkspaceNotEmptyError) {
      return kept("thread-inside", { workspaceId, log });
    }
    log.warn({ err: error, workspaceId, cwd }, "Worktree kept: archive after last thread failed");
    return kept("archive-failed", { workspaceId, log });
  }
  log.info({ workspaceId, cwd }, "Archived worktree after its last thread was archived");
  return { kind: "released" };
}
