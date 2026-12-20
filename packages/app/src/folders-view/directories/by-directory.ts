import type { WorkspaceDescriptor } from "@/stores/session-store";

export interface DirectoryRecordInput {
  serverId: string;
  id: string;
  projectId: string;
  projectDisplayName: string;
  projectRootPath: string;
  workspaceDirectory: string;
  workspaceKind: "local_checkout" | "worktree" | "directory";
  projectKind: "git" | "non_git" | "directory";
  createdAt: Date | null;
  hidden: boolean;
}

export interface DirectoryThreadInput {
  serverId: string;
  id: string;
  workspaceId: string | undefined;
}

export interface DirectoryNode {
  key: string;
  serverId: string;
  path: string;
  name: string;
  kind: "repository" | "worktree" | "directory";
  recordIds: string[];
  threadIds: string[];
  children: DirectoryNode[];
}

export function readDirectoryWorkspaceKind(
  kind: WorkspaceDescriptor["workspaceKind"],
): DirectoryRecordInput["workspaceKind"] {
  // COMPAT(directoryWorkspaceKind): older Hosts send "checkout" for a local checkout.
  return kind === "checkout" ? "local_checkout" : kind;
}

// Every trailing slash goes, so "/a/b//" and "/a/b" are one directory; "/" stays the root.
function normalizePath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed === "" && path.startsWith("/") ? "/" : trimmed;
}

function directoryKey(serverId: string, path: string): string {
  return `${serverId}\n${path}`;
}

// A missing or invalid date sorts last, so such a record is never kept over a dated one.
function createdTime(record: DirectoryRecordInput): number {
  const time = record.createdAt?.getTime();
  return time !== undefined && Number.isFinite(time) ? time : Infinity;
}

function compareRecords(left: DirectoryRecordInput, right: DirectoryRecordInput): number {
  const leftTime = createdTime(left);
  const rightTime = createdTime(right);
  if (leftTime !== rightTime) return leftTime - rightTime;
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

function compareNodes(left: DirectoryNode, right: DirectoryNode): number {
  return left.name.localeCompare(right.name) || left.path.localeCompare(right.path);
}

function findPathParent(
  node: DirectoryNode,
  nodes: ReadonlyMap<string, DirectoryNode>,
): DirectoryNode | undefined {
  if (node.path === "/") return undefined;
  let boundary = node.path.lastIndexOf("/");
  while (boundary >= 0) {
    const parentPath = boundary === 0 ? "/" : node.path.slice(0, boundary);
    const candidate = nodes.get(directoryKey(node.serverId, parentPath));
    if (candidate) return candidate;
    boundary = boundary === 0 ? -1 : node.path.lastIndexOf("/", boundary - 1);
  }
  return undefined;
}

interface NestDirectoriesInput {
  nodesByKey: ReadonlyMap<string, DirectoryNode>;
  repositoriesByProject: ReadonlyMap<string, DirectoryNode[]>;
  worktreeProjects: ReadonlyMap<DirectoryNode, string[]>;
}

function nestDirectories(input: NestDirectoriesInput): DirectoryNode[] {
  const { nodesByKey, repositoriesByProject, worktreeProjects } = input;
  const sortedNodes = [...nodesByKey.values()].sort(compareNodes);
  const parents = new Map<DirectoryNode, DirectoryNode>();
  for (const node of sortedNodes) {
    const parent = findPathParent(node, nodesByKey);
    if (parent) parents.set(node, parent);
  }

  for (const node of sortedNodes) {
    const projectIds = worktreeProjects.get(node);
    if (parents.has(node) || !projectIds) continue;
    const repositories = projectIds.flatMap(
      (projectId) => repositoriesByProject.get(directoryKey(node.serverId, projectId)) ?? [],
    );
    repositories.sort(compareNodes);
    const [parent] = repositories;
    if (!parent) continue;
    let ancestor: DirectoryNode | undefined = parent;
    while (ancestor && ancestor !== node) ancestor = parents.get(ancestor);
    if (!ancestor) parents.set(node, parent);
  }

  const roots: DirectoryNode[] = [];
  for (const node of sortedNodes) {
    const parent = parents.get(node);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

interface GroupByDirectoryInput {
  records: readonly DirectoryRecordInput[];
  threads: readonly DirectoryThreadInput[];
}

export function groupByDirectory(input: GroupByDirectoryInput): DirectoryNode[] {
  const recordsByDirectory = new Map<string, DirectoryRecordInput[]>();
  for (const record of input.records) {
    if (record.hidden || record.workspaceDirectory.trim() === "") continue;
    const key = directoryKey(record.serverId, normalizePath(record.workspaceDirectory));
    const records = recordsByDirectory.get(key);
    if (records) records.push(record);
    else recordsByDirectory.set(key, [record]);
  }

  const nodesByKey = new Map<string, DirectoryNode>();
  const nodesByRecord = new Map<string, DirectoryNode>();
  const repositoriesByProject = new Map<string, DirectoryNode[]>();
  const worktreeProjects = new Map<DirectoryNode, string[]>();
  for (const [key, records] of recordsByDirectory) {
    records.sort(compareRecords);
    const first = records[0];
    const path = normalizePath(first.workspaceDirectory);
    const worktree = records.some((record) => record.workspaceKind === "worktree");
    const repositoryRecords = records.filter(
      (record) => record.projectKind === "git" && path === normalizePath(record.projectRootPath),
    );
    const [repository] = repositoryRecords;
    let kind: DirectoryNode["kind"] = "directory";
    let name = path === "/" ? path : path.slice(path.lastIndexOf("/") + 1);
    if (worktree) {
      kind = "worktree";
    } else if (repository) {
      kind = "repository";
      name = repository.projectDisplayName.trim() || name;
    }

    const node: DirectoryNode = {
      key,
      serverId: first.serverId,
      path,
      name,
      kind,
      recordIds: records.map((record) => record.id),
      threadIds: [],
      children: [],
    };
    nodesByKey.set(key, node);
    if (node.kind === "repository") {
      const projectIds = new Set(repositoryRecords.map((record) => record.projectId));
      for (const projectId of projectIds) {
        const projectKey = directoryKey(node.serverId, projectId);
        const repositories = repositoriesByProject.get(projectKey);
        if (repositories) repositories.push(node);
        else repositoriesByProject.set(projectKey, [node]);
      }
    }
    if (node.kind === "worktree") {
      const projects = records.filter((record) => record.workspaceKind === "worktree");
      worktreeProjects.set(
        node,
        projects.map((record) => record.projectId),
      );
    }
    for (const id of node.recordIds) {
      nodesByRecord.set(directoryKey(node.serverId, id), node);
    }
  }

  for (const thread of input.threads) {
    if (thread.workspaceId === undefined) continue;
    const node = nodesByRecord.get(directoryKey(thread.serverId, thread.workspaceId));
    if (node) node.threadIds.push(thread.id);
  }

  return nestDirectories({ nodesByKey, repositoriesByProject, worktreeProjects });
}

/** One entry per daemon; with more than one, each is labelled so same-named folders differ. */
export function daemonSections(
  serverIds: readonly string[],
  labels: ReadonlyMap<string, string>,
): Array<{ serverId: string; label: string | null }> {
  const unique = [...new Set(serverIds)];
  return unique.map((serverId) => ({
    serverId,
    label: unique.length > 1 ? labels.get(serverId)?.trim() || serverId : null,
  }));
}
