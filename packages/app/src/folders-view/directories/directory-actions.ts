import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";

import type { DirectoryNode } from "./by-directory";
import {
  archiveOutcome,
  hostMovesThreads,
  mayArchiveEmptyRecord,
  planMerge,
  samePlan,
  type MergePlan,
} from "./merge-plan";
import { archiveConfirmMessage, type TerminalCount } from "./perform-action";
import { runMerge } from "./run-merge";
import { buildDirectories } from "./use-directories";
import { DIRECTORY_WORDS as words, threadCount } from "./words";

export type DirectoryAction =
  | { kind: "merge"; node: DirectoryNode; plan: Extract<MergePlan, { kind: "plan" }> }
  | { kind: "archive"; node: DirectoryNode; recordId: string };

function findDirectory(nodes: readonly DirectoryNode[], key: string): DirectoryNode | undefined {
  for (const node of nodes) {
    if (node.key === key) return node;
    const child = findDirectory(node.children, key);
    if (child) return child;
  }
  return undefined;
}

export function planDirectoryMerge(node: DirectoryNode, agents: Iterable<Agent>): MergePlan {
  const inputs = Array.from(agents, ({ id, workspaceId, parentAgentId, archivedAt }) => ({
    id,
    workspaceId,
    parentAgentId,
    archivedAt,
  }));
  return planMerge({ node, agents: inputs });
}

async function countRecordTerminals(serverId: string, workspaceId: string): Promise<TerminalCount> {
  const client = getHostRuntimeStore().getSnapshot(serverId)?.client;
  if (!client) return { kind: "unknown" };
  try {
    const listed = await client.listTerminals(undefined, undefined, { workspaceId });
    return { kind: "known", count: listed.terminals.length };
  } catch {
    return { kind: "unknown" };
  }
}

export async function confirmDirectoryAction(
  action: DirectoryAction,
  closeTerminals: (count: number) => string,
): Promise<boolean> {
  if (action.kind === "archive") {
    const terminals = await countRecordTerminals(action.node.serverId, action.recordId);
    return confirmDialog({
      title: words.archiveTitle,
      message: archiveConfirmMessage({ terminals, closeTerminals }),
      confirmLabel: words.archive,
      destructive: true,
    });
  }
  const threads = threadCount(action.plan.moves.length);
  const records = action.plan.emptied.length + 1;
  return confirmDialog({
    title: words.mergeTitle,
    message: `${words.merge} ${records} ${words.records}. ${words.moveThreads} ${threads} ${words.intoOldestRecord}`,
    confirmLabel: words.merge,
  });
}

/** Runs an action the owner has already confirmed. */
export async function runDirectoryAction(
  action: DirectoryAction,
  untitledThread: string,
): Promise<string | null> {
  const { serverId, key } = action.node;
  const snapshot = getHostRuntimeStore().getSnapshot(serverId);
  if (snapshot?.connectionStatus !== "online" || !snapshot.client) return words.disconnected;

  const session = useSessionStore.getState().sessions[serverId];
  if (!session?.hasHydratedWorkspaces || snapshot.agentDirectoryStatus !== "ready") {
    return words.loadingDirectory;
  }
  const { agents, workspaces } = session;
  const nodes = buildDirectories({ serverId, workspaces, agents });
  const node = findDirectory(nodes, key);
  if (!node) return words.changed;

  if (action.kind === "archive") {
    const record = workspaces.get(action.recordId);
    const hasUnarchivedThread = node.threadIds.some(
      (id) => agents.get(id)?.workspaceId === action.recordId,
    );
    if (!mayArchiveEmptyRecord({ node, record, hasUnarchivedThread })) return words.changed;
    // COMPAT(threadFolders): only a daemon that files threads in folders checks emptiness itself.
    const requireEmpty = session.serverInfo?.features?.threadFolders === true;
    const archived = await snapshot.client.archiveWorkspace(
      action.recordId,
      undefined,
      requireEmpty ? { requireEmpty: true } : undefined,
    );
    const outcome = archiveOutcome(archived);
    if (outcome.kind === "changed") return words.changed;
    return outcome.kind === "failed" ? outcome.error : words.archiveSuccess;
  }

  if (!hostMovesThreads(session.serverInfo?.features)) return words.updateHostToMerge;
  const plan = planDirectoryMerge(node, agents.values());
  if (plan.kind !== "plan" || !samePlan(action.plan, plan)) return words.changed;

  const client = snapshot.client;
  const result = await runMerge({
    plan,
    moveAgent: (agentId, workspaceId) => client.moveAgent(agentId, workspaceId),
    isConnected: () => getHostRuntimeStore().getSnapshot(serverId)?.connectionStatus === "online",
  });
  const refusals = result.refused.map(({ agentId, message }) => {
    const title = agents.get(agentId)?.title?.trim() || untitledThread;
    return `${title} — ${message}`;
  });
  const summary =
    result.moved.length > 0
      ? `${words.moved} ${threadCount(result.moved.length)}.`
      : words.nothingMoved;
  return [summary, ...refusals].join(" · ");
}
