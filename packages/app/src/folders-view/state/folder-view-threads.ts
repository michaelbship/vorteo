import type { FolderViewThread } from "@/folders-view/model/rows";
import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import type { Agent } from "@/stores/session-store";
import {
  buildWorkspaceThreadRows,
  type WorkspaceThreadRow,
} from "@/utils/workspace-agent-activity";

export interface FolderSidebarThread extends FolderViewThread {
  row: WorkspaceThreadRow;
}

interface FolderSidebarThreadsInput {
  agentsByServer: ReadonlyMap<string, ReadonlyMap<string, Agent>>;
  workspaceEntries: ReadonlyMap<string, SidebarWorkspaceEntry>;
  managedWorkspaceIdsByKey?: ReadonlyMap<string, readonly string[]>;
}

export function toFolderSidebarThreads({
  agentsByServer,
  workspaceEntries,
  managedWorkspaceIdsByKey,
}: FolderSidebarThreadsInput): FolderSidebarThread[] {
  const threads: FolderSidebarThread[] = [];
  for (const entry of workspaceEntries.values()) {
    const agents = agentsByServer.get(entry.serverId);
    if (!agents) continue;

    const workspaceIds = [
      entry.workspaceId,
      ...(managedWorkspaceIdsByKey?.get(entry.workspaceKey) ?? []),
    ];
    const rows = workspaceIds.flatMap((workspaceId) =>
      buildWorkspaceThreadRows(agents, workspaceId),
    );
    for (const row of rows) {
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
        row,
      });
    }
  }
  return threads;
}
