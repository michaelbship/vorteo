import { shallow } from "zustand/shallow";
import {
  folderViewThreadKey,
  type FolderViewThread,
  type FolderViewThreadKey,
} from "@/folders-view/model/rows";
import {
  readThreadPinnedAtLabel,
  resolveEffectiveThreadPinnedAt,
  THREAD_PINNED_AT_LABEL,
  type PinnedThreadOptimisticEntry,
} from "@/hooks/use-sidebar-thread-pins";
import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import type { Agent } from "@/stores/session-store";
import {
  buildWorkspaceThreadRows,
  type WorkspaceThreadRow,
} from "@/utils/workspace-agent-activity";

export interface FolderSidebarThread extends FolderViewThread {
  /** The workspace the thread runs in: its Space's, or one that Space's row also lists. */
  workspaceId: string;
  row: WorkspaceThreadRow;
}

interface FolderSidebarThreadsInput {
  agentsByServer: ReadonlyMap<string, ReadonlyMap<string, Agent>>;
  workspaceEntries: ReadonlyMap<string, SidebarWorkspaceEntry>;
  managedWorkspaceIdsByKey?: ReadonlyMap<string, readonly string[]>;
  /** Each daemon's threads whose archive Undo is still pending; they are not drawn, as today. */
  pendingArchiveByServer?: ReadonlyMap<string, ReadonlySet<string>>;
}

export function toFolderSidebarThreads({
  agentsByServer,
  workspaceEntries,
  managedWorkspaceIdsByKey,
  pendingArchiveByServer,
}: FolderSidebarThreadsInput): FolderSidebarThread[] {
  const threads: FolderSidebarThread[] = [];
  for (const entry of workspaceEntries.values()) {
    const agents = agentsByServer.get(entry.serverId);
    if (!agents) continue;

    const workspaceIds = [
      entry.workspaceId,
      ...(managedWorkspaceIdsByKey?.get(entry.workspaceKey) ?? []),
    ];
    const pending = pendingArchiveByServer?.get(entry.serverId);
    const rows = workspaceIds.flatMap((workspaceId) =>
      buildWorkspaceThreadRows(agents, workspaceId, pending).map((row) => ({ workspaceId, row })),
    );
    for (const { workspaceId, row } of rows) {
      const agent = agents.get(row.agentId);
      if (!agent) continue;
      threads.push({
        serverId: entry.serverId,
        id: agent.id,
        title: row.title,
        labels: agent.labels,
        spaceId: entry.workspaceId,
        projectKey: entry.projectViewKey,
        directoryKey: entry.projectViewKey,
        worktree: entry.workspaceKind === "worktree",
        starterId: agent.parentAgentId,
        archived: false,
        workspaceId,
        row,
      });
    }
  }
  return threads;
}

/**
 * Whether a thread is filed and drawn the same. Its time in the state is left out: it moves with
 * every update of a working thread, no line shows it, and the threads arrive sorted by it.
 */
export function sameFolderSidebarThread(
  { row, labels, ...thread }: FolderSidebarThread,
  { row: otherRow, labels: otherLabels, ...other }: FolderSidebarThread,
): boolean {
  return (
    shallow(thread, other) &&
    shallow(labels, otherLabels) &&
    shallow({ ...row, enteredAt: null }, { ...otherRow, enteredAt: null })
  );
}

/**
 * The threads the owner pinned, by the sidebar's own pin (the thread's pinned-at label, with a pin
 * or unpin still in flight shown as it will be). The folder sidebar draws them first within the
 * folder each shows in; the Pinned section stays as it is.
 */
export function folderPinnedThreads(
  threads: readonly FolderViewThread[],
  overrides: Readonly<Record<string, PinnedThreadOptimisticEntry>>,
): ReadonlySet<FolderViewThreadKey> {
  const pinned = new Set<FolderViewThreadKey>();
  for (const thread of threads) {
    const pinnedAt = resolveEffectiveThreadPinnedAt({
      serverId: thread.serverId,
      agentId: thread.id,
      serverPinnedAt: pinnedAtLabel(thread.labels),
      overrides,
    });
    if (pinnedAt !== null) pinned.add(folderViewThreadKey(thread));
  }
  return pinned;
}

/** The sidebar's pin label, read from a thread's labels, whose values are not all text. */
function pinnedAtLabel(labels: FolderViewThread["labels"]): string | null {
  const raw = labels?.[THREAD_PINNED_AT_LABEL];
  return typeof raw === "string"
    ? readThreadPinnedAtLabel({ [THREAD_PINNED_AT_LABEL]: raw })
    : null;
}
