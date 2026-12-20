import type { Logger } from "pino";
import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";

import type { StoredAgentRecord } from "../agent/agent-storage.js";
import { archiveAgentCommand } from "../agent/lifecycle-command.js";
import { pendingCodexAsyncQuestions } from "../agent/providers/codex/async-questions.js";
import { pendingQuestionBlockReason } from "../agent/questions/model.js";
import { checkWorktreeRecord, worksInside } from "../thread-worktree-release/release.js";
import type { WorkspaceGitRuntimeSnapshot } from "../workspace-git-service.js";
import { isPaseoOwnedWorktreeCwd } from "../../utils/worktree.js";
import type { AutoArchiveArchiveOptions } from "./archive-if-safe.js";

// With threads filed in folders, a merged pull request archives the record's own threads
// instead of the worktree's record. Archiving the last of them reaches the thread-archived
// listener, which releases the worktree only after its own checks. Nothing is archived while
// any thread inside the worktree, or an internal child of one, is working or waiting.

export interface ArchiveThreadsIfSafeDependencies {
  isPaseoOwnedWorktreeCwd: typeof isPaseoOwnedWorktreeCwd;
  archiveAgentCommand: typeof archiveAgentCommand;
}

const defaultDependencies: ArchiveThreadsIfSafeDependencies = {
  isPaseoOwnedWorktreeCwd,
  archiveAgentCommand,
};

export interface LiveThreadState {
  lifecycle: string;
  pendingPermissions: { size: number };
  inFlightPermissionResponses: { size: number };
}

function liveIsBusy(live: LiveThreadState): boolean {
  return (
    live.lifecycle === "running" ||
    live.lifecycle === "initializing" ||
    live.pendingPermissions.size > 0 ||
    live.inFlightPermissionResponses.size > 0
  );
}

export interface ThreadRuntimeState {
  live: LiveThreadState | null | undefined;
  hasInFlightRun: boolean;
}

export function isWorkingOrWaiting(
  record: Pick<StoredAgentRecord, "id" | "lastStatus" | "questions" | "persistence">,
  state: ThreadRuntimeState,
): boolean {
  const { live, hasInFlightRun } = state;
  if (hasInFlightRun || (live && liveIsBusy(live))) {
    return true;
  }
  if (record.lastStatus === "running" || record.lastStatus === "initializing") {
    return true;
  }
  // An open question, or an answer not yet delivered.
  if (pendingQuestionBlockReason(record.questions) !== null) {
    return true;
  }
  return pendingCodexAsyncQuestions(record.persistence).length > 0;
}

// What the merge watcher needs to know: only "archived" ends its interest in this pull request.
export type ArchiveThreadsOutcome =
  | { kind: "not-eligible" }
  | { kind: "kept-working" }
  | { kind: "archive-failed"; agentId: string }
  | { kind: "archived"; agentIds: string[] };

const NOT_ELIGIBLE: ArchiveThreadsOutcome = { kind: "not-eligible" };

interface ArchiveThreadsInput {
  workspaceId: string;
  snapshot: WorkspaceGitRuntimeSnapshot;
  options: AutoArchiveArchiveOptions;
  log: Logger;
  deps?: ArchiveThreadsIfSafeDependencies;
}

export async function archiveThreadsIfSafe(
  input: ArchiveThreadsInput,
): Promise<ArchiveThreadsOutcome> {
  try {
    return await archiveThreadsChecked(input, input.deps ?? defaultDependencies);
  } catch (error) {
    input.log.warn(
      { err: error, workspaceId: input.workspaceId, cwd: input.snapshot.cwd },
      "Merged pull request: threads kept; a check failed",
    );
    return NOT_ELIGIBLE;
  }
}

function isMergedCleanAndPushed(snapshot: WorkspaceGitRuntimeSnapshot): boolean {
  const pullRequest = snapshot.forge.pullRequest;
  if (
    !pullRequest?.isMerged ||
    !snapshot.git.headSha ||
    snapshot.git.headSha !== pullRequest.headSha ||
    snapshot.forge.error
  ) {
    return false;
  }
  if (snapshot.git.isDirty !== false) {
    return false;
  }
  return (
    (snapshot.git.aheadOfOrigin === null || snapshot.git.aheadOfOrigin === 0) &&
    (snapshot.git.behindOfOrigin === null || snapshot.git.behindOfOrigin === 0)
  );
}

async function archiveThreadsChecked(
  input: ArchiveThreadsInput,
  deps: ArchiveThreadsIfSafeDependencies,
): Promise<ArchiveThreadsOutcome> {
  const { workspaceId, snapshot, options, log } = input;
  const cwd = snapshot.cwd;
  const pullRequest = snapshot.forge.pullRequest;
  if (
    options.threadFoldersEnabled?.() !== true ||
    options.daemonConfigStore.get().autoArchiveAfterMerge !== true
  ) {
    return NOT_ELIGIBLE;
  }
  if (!pullRequest || !isMergedCleanAndPushed(snapshot)) {
    return NOT_ELIGIBLE;
  }
  const ownership = await deps.isPaseoOwnedWorktreeCwd(cwd, {
    paseoHome: options.paseoHome,
    worktreesRoot: options.paseoWorktreesBaseRoot,
  });
  if (!ownership.allowed) {
    return NOT_ELIGIBLE;
  }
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

  // Judge "inside" against the folder archiving would remove, not a subfolder record's cwd.
  const root = recordCheck.workspace.worktreeRoot ?? ownership.worktreePath ?? cwd;
  const worktree = { workspaceId, cwd: root };
  const inside = (await options.agentStorage.list()).filter((record) =>
    worksInside(record, worktree),
  );
  if (anyBusy(inside, worktree, options)) {
    log.info(
      { workspaceId, cwd, pullRequestUrl: pullRequest.url },
      "Merged pull request: threads kept because one is working or waiting",
    );
    return { kind: "kept-working" };
  }
  // Only the record's own threads; a sibling record's threads stay and keep the worktree.
  const own = inside.filter((record) => record.workspaceId === workspaceId);
  return archiveInOrder({ threads: own, workspaceId, cwd, options, log, deps });
}

function anyBusy(
  inside: readonly StoredAgentRecord[],
  worktree: { workspaceId: string; cwd: string },
  options: AutoArchiveArchiveOptions,
): boolean {
  if (inside.some((record) => threadIsBusy(record, options))) {
    return true;
  }
  // A live thread inside that storage does not list yet.
  return options.agentManager
    .listAgents()
    .some(
      (agent) =>
        worksInside(
          { cwd: agent.cwd, workspaceId: agent.workspaceId, archivedAt: null },
          worktree,
        ) &&
        (liveIsBusy(agent) || options.agentManager.hasInFlightRun(agent.id)),
    );
}

// A thread is busy when it, or an internal child its archive would take with it, is working
// or waiting. A state that cannot be read counts as busy.
function threadIsBusy(record: StoredAgentRecord, options: AutoArchiveArchiveOptions): boolean {
  try {
    const manager = options.agentManager;
    return (
      isWorkingOrWaiting(record, {
        live: manager.getAgent(record.id),
        hasInFlightRun: manager.hasInFlightRun(record.id),
      }) || hasBusyInternalChild(record.id, options)
    );
  } catch {
    return true;
  }
}

function hasBusyInternalChild(rootId: string, options: AutoArchiveArchiveOptions): boolean {
  const internal = options.agentManager
    .listAgents({ includeInternal: true })
    .filter((agent) => agent.internal);
  const pending = [rootId];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const parentId = pending.pop();
    if (parentId === undefined || seen.has(parentId)) continue;
    seen.add(parentId);
    for (const agent of internal) {
      if (getParentAgentIdFromLabels(agent.labels) !== parentId) continue;
      if (liveIsBusy(agent) || options.agentManager.hasInFlightRun(agent.id)) return true;
      pending.push(agent.id);
    }
  }
  return false;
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
      if (!fresh || threadIsBusy(fresh, options)) {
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
