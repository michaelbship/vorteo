import type { Logger } from "pino";

import type { StoredAgentRecord } from "../agent/agent-storage.js";
import { archiveAgentCommand } from "../agent/lifecycle-command.js";
import { checkWorktreeRecord, worksInside } from "../thread-worktree-release/release.js";
import type { WorkspaceGitRuntimeSnapshot } from "../workspace-git-service.js";
import { isPaseoOwnedWorktreeCwd } from "../../utils/worktree.js";
import type { AutoArchiveArchiveOptions } from "./archive-if-safe.js";

// With threads filed in folders, a merged pull request archives the threads
// working in its worktree instead of the worktree's record. Archiving the last
// of them reaches the thread-archived listener, which releases the worktree
// only after its own checks. Nothing is archived while any thread is working
// or waiting.

export interface ArchiveThreadsIfSafeDependencies {
  isPaseoOwnedWorktreeCwd: typeof isPaseoOwnedWorktreeCwd;
  archiveAgentCommand: typeof archiveAgentCommand;
}

const defaultDependencies: ArchiveThreadsIfSafeDependencies = {
  isPaseoOwnedWorktreeCwd,
  archiveAgentCommand,
};

export function isWorkingOrWaiting(
  record: Pick<StoredAgentRecord, "id" | "lastStatus" | "questions">,
  live: { lifecycle: string; pendingPermissions: { size: number } } | null | undefined,
): boolean {
  if (live) {
    if (live.lifecycle === "running" || live.lifecycle === "initializing") {
      return true;
    }
    if (live.pendingPermissions.size > 0) {
      return true;
    }
  }
  if (record.lastStatus === "running") {
    return true;
  }
  return record.questions?.some((question) => question.status === "open") === true;
}

// What the merge watcher needs to know: only "archived" ends its interest in this pull request.
export type ArchiveThreadsOutcome =
  | { kind: "not-eligible" }
  | { kind: "kept-working" }
  | { kind: "archive-failed"; agentId: string }
  | { kind: "archived"; agentIds: string[] };

const NOT_ELIGIBLE: ArchiveThreadsOutcome = { kind: "not-eligible" };

export async function archiveThreadsIfSafe(input: {
  workspaceId: string;
  snapshot: WorkspaceGitRuntimeSnapshot;
  options: AutoArchiveArchiveOptions;
  log: Logger;
  deps?: ArchiveThreadsIfSafeDependencies;
}): Promise<ArchiveThreadsOutcome> {
  const { workspaceId, snapshot, options, log } = input;
  const deps = input.deps ?? defaultDependencies;
  const cwd = snapshot.cwd;
  const pullRequest = snapshot.forge.pullRequest;

  if (
    !pullRequest?.isMerged ||
    !snapshot.git.headSha ||
    snapshot.git.headSha !== pullRequest.headSha ||
    snapshot.forge.error
  ) {
    return NOT_ELIGIBLE;
  }
  if (snapshot.git.isDirty !== false) {
    return NOT_ELIGIBLE;
  }
  if (
    (snapshot.git.aheadOfOrigin !== null && snapshot.git.aheadOfOrigin !== 0) ||
    (snapshot.git.behindOfOrigin !== null && snapshot.git.behindOfOrigin !== 0)
  ) {
    return NOT_ELIGIBLE;
  }

  const ownership = await deps.isPaseoOwnedWorktreeCwd(cwd, {
    paseoHome: options.paseoHome,
    worktreesRoot: options.paseoWorktreesBaseRoot,
  });
  if (!ownership.allowed) {
    return NOT_ELIGIBLE;
  }

  let threads: StoredAgentRecord[];
  try {
    // The release's own record checks: a protected or Factory-held worktree keeps its threads.
    const recordCheck = await checkWorktreeRecord(options, workspaceId);
    if (recordCheck.kind === "kept") {
      log.info(
        { workspaceId, cwd, reason: recordCheck.reason },
        "Merged pull request: threads kept because of the worktree's record",
      );
      return NOT_ELIGIBLE;
    }
    if ((await options.getAutoArchivedChangeRequestUrl(workspaceId)) === pullRequest.url) {
      return NOT_ELIGIBLE;
    }
    threads = (await options.agentStorage.list()).filter((record) =>
      worksInside(record, { workspaceId, cwd }),
    );
  } catch (error) {
    log.warn({ err: error, workspaceId, cwd }, "Merged pull request: threads kept; a read failed");
    return NOT_ELIGIBLE;
  }
  if (
    threads.some((record) => isWorkingOrWaiting(record, options.agentManager.getAgent(record.id)))
  ) {
    log.info(
      { workspaceId, cwd, pullRequestUrl: pullRequest.url },
      "Merged pull request: threads kept because one is working or waiting",
    );
    return { kind: "kept-working" };
  }

  return archiveInOrder({ threads, workspaceId, cwd, options, log, deps });
}

async function archiveInOrder(input: {
  threads: readonly StoredAgentRecord[];
  workspaceId: string;
  cwd: string;
  options: AutoArchiveArchiveOptions;
  log: Logger;
  deps: ArchiveThreadsIfSafeDependencies;
}): Promise<ArchiveThreadsOutcome> {
  const { threads, workspaceId, cwd, options, log, deps } = input;
  for (const record of threads) {
    try {
      // A thread may have started, asked or waited since the check above.
      const fresh = await options.agentStorage.get(record.id);
      if (!fresh || isWorkingOrWaiting(fresh, options.agentManager.getAgent(record.id))) {
        log.info(
          { workspaceId, cwd, agentId: record.id },
          "Merged pull request: a thread started working; the rest are kept",
        );
        return { kind: "kept-working" };
      }
      await deps.archiveAgentCommand(
        { agentManager: options.agentManager, agentStorage: options.agentStorage, logger: log },
        record.id,
        { guardOpenQuestions: true },
      );
    } catch (error) {
      log.warn(
        { err: error, workspaceId, cwd, agentId: record.id },
        "Merged pull request: archiving a thread failed; the rest are kept",
      );
      return { kind: "archive-failed", agentId: record.id };
    }
  }
  return { kind: "archived", agentIds: threads.map((record) => record.id) };
}
