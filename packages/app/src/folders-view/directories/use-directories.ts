import { useMemo } from "react";

import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";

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
  const threads: DirectoryThreadInput[] = [];
  for (const agent of agents?.values() ?? []) {
    if (agent.archivedAt) continue;
    threads.push({ serverId, id: agent.id, workspaceId: agent.workspaceId });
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
  const nodes = useMemo(
    () => buildDirectories({ serverId, workspaces, agents }),
    [serverId, workspaces, agents],
  );
  return { nodes, agents };
}
