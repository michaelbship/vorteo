import { useMemo } from "react";

import { usePendingArchiveAgentIds } from "@/hooks/use-archive-agent";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { buildWorkspaceThreadRows } from "@/utils/workspace-agent-activity";

import {
  groupByDirectory,
  readDirectoryWorkspaceKind,
  type DirectoryNode,
  type DirectoryRecordInput,
  type DirectoryThreadInput,
} from "./by-directory";

interface BuildDirectoriesInput {
  serverId: string;
  workspaces: ReadonlyMap<string, WorkspaceDescriptor> | undefined;
  agents: ReadonlyMap<string, Agent> | undefined;
  /** Threads whose archive Undo is still pending; they are not listed, as today. */
  pendingArchive?: ReadonlySet<string>;
}

export function buildDirectories(input: BuildDirectoriesInput): DirectoryNode[] {
  const { serverId, workspaces, agents, pendingArchive } = input;
  const records: DirectoryRecordInput[] = [];
  for (const workspace of workspaces?.values() ?? []) {
    records.push({
      serverId,
      id: workspace.id,
      projectId: workspace.projectId,
      projectDisplayName: workspace.projectDisplayName,
      projectRootPath: workspace.projectRootPath,
      workspaceDirectory: workspace.workspaceDirectory,
      workspaceKind: readDirectoryWorkspaceKind(workspace.workspaceKind),
      projectKind: workspace.projectKind,
      createdAt: workspace.createdAt,
      hidden: Boolean(
        workspace.background ||
        workspace.factoryMembership ||
        workspace.projectSystem ||
        workspace.systemMembership,
      ),
    });
  }
  // The threads today's sidebar lists under each workspace, so a directory's count is what it draws.
  const threads: DirectoryThreadInput[] = [];
  if (agents) {
    for (const workspace of workspaces?.values() ?? []) {
      for (const row of buildWorkspaceThreadRows(agents, workspace.id, pendingArchive)) {
        threads.push({ serverId, id: row.agentId, workspaceId: workspace.id });
      }
    }
  }
  return groupByDirectory({ records, threads });
}

interface DirectoriesSnapshot {
  nodes: DirectoryNode[];
  agents: Map<string, Agent> | undefined;
}

export function useDirectories(serverId: string): DirectoriesSnapshot {
  const workspaces = useSessionStore((state) => state.sessions[serverId]?.workspaces);
  const agents = useSessionStore((state) => state.sessions[serverId]?.agents);
  const pendingArchive = usePendingArchiveAgentIds(serverId);
  const nodes = useMemo(
    () => buildDirectories({ serverId, workspaces, agents, pendingArchive }),
    [serverId, workspaces, agents, pendingArchive],
  );
  return { nodes, agents };
}
