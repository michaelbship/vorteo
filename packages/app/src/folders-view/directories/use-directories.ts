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
}

export function buildDirectories(input: BuildDirectoriesInput): DirectoryNode[] {
  const { serverId, workspaces, agents } = input;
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
  // Every unarchived thread: the Directories page plans and checks merges from this whole list,
  // and its action re-plans from the same. By directory narrows what it draws with
  // listedDirectoryThreads.
  const threads: DirectoryThreadInput[] = [];
  for (const agent of agents?.values() ?? []) {
    if (agent.archivedAt) continue;
    threads.push({ serverId, id: agent.id, workspaceId: agent.workspaceId });
  }
  return groupByDirectory({ records, threads });
}

/**
 * The threads By directory draws and counts: those today's sidebar lists under each workspace,
 * without a same-workspace subagent or a thread whose archive Undo is still pending.
 */
export function listedDirectoryThreads(
  workspaces: ReadonlyMap<string, WorkspaceDescriptor> | undefined,
  agents: ReadonlyMap<string, Agent> | undefined,
  pendingArchive: ReadonlySet<string>,
): ReadonlySet<string> {
  const listed = new Set<string>();
  if (!agents) return listed;
  for (const workspace of workspaces?.values() ?? []) {
    for (const row of buildWorkspaceThreadRows(agents, workspace.id, pendingArchive)) {
      listed.add(row.agentId);
    }
  }
  return listed;
}

interface DirectoriesSnapshot {
  nodes: DirectoryNode[];
  agents: Map<string, Agent> | undefined;
  /** What By directory draws and counts; see listedDirectoryThreads. */
  listed: ReadonlySet<string>;
}

export function useDirectories(serverId: string): DirectoriesSnapshot {
  const workspaces = useSessionStore((state) => state.sessions[serverId]?.workspaces);
  const agents = useSessionStore((state) => state.sessions[serverId]?.agents);
  const pendingArchive = usePendingArchiveAgentIds(serverId);
  const nodes = useMemo(
    () => buildDirectories({ serverId, workspaces, agents }),
    [serverId, workspaces, agents],
  );
  const listed = useMemo(
    () => listedDirectoryThreads(workspaces, agents, pendingArchive),
    [workspaces, agents, pendingArchive],
  );
  return { nodes, agents, listed };
}
