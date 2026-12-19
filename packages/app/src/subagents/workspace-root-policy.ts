import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import {
  normalizeWorkspaceOpaqueId,
  resolveWorkspaceMapKeyByIdentity,
} from "@/utils/workspace-identity";

type WorkspaceAgent = Pick<Agent, "parentAgentId" | "workspaceId">;

export function isWorkspaceRootAgent(
  agent: WorkspaceAgent,
  parentAgent: (Pick<Agent, "workspaceId"> & { archivedAt?: Date | string | null }) | undefined,
): boolean {
  if (!agent.parentAgentId) {
    return true;
  }
  if (!parentAgent || parentAgent.archivedAt) {
    return true;
  }

  const workspaceId = normalizeWorkspaceOpaqueId(agent.workspaceId);
  const parentWorkspaceId = normalizeWorkspaceOpaqueId(parentAgent.workspaceId);
  return Boolean(workspaceId && parentWorkspaceId && workspaceId !== parentWorkspaceId);
}

export interface AgentPresentation {
  rootAgentId: string;
  workspaceId: string | null;
}

type PresentationAgent = Pick<Agent, "id" | "workspaceId" | "parentAgentId" | "archivedAt">;

function findWorkspace(
  workspaces: Map<string, WorkspaceDescriptor>,
  workspaceId: string,
): WorkspaceDescriptor | undefined {
  const workspaceKey = resolveWorkspaceMapKeyByIdentity({ workspaces, workspaceId });
  return workspaceKey ? workspaces.get(workspaceKey) : undefined;
}

function isDurableWorkspace(workspace: WorkspaceDescriptor): boolean {
  return Boolean(
    workspace.standing ||
    workspace.protected ||
    workspace.systemMembership ||
    workspace.factoryMembership,
  );
}

function hasDistinctExplicitProjectMembership(
  left: Pick<WorkspaceDescriptor, "projectMembership">,
  right: Pick<WorkspaceDescriptor, "projectMembership">,
): boolean {
  const leftKey = left.projectMembership?.key ?? null;
  const rightKey = right.projectMembership?.key ?? null;
  return Boolean(leftKey && leftKey !== rightKey);
}

function blocksCrossWorkspaceClimb(
  workspaces: Map<string, WorkspaceDescriptor>,
  currentWorkspaceId: string | null,
  parentWorkspaceId: string,
): boolean {
  if (!currentWorkspaceId || currentWorkspaceId === parentWorkspaceId) return false;
  const currentWorkspace = findWorkspace(workspaces, currentWorkspaceId);
  if (!currentWorkspace) return false;
  // Only ephemeral git worktree workspaces (such as isolated worker worktrees) climb into their
  // parent's workspace. Every durable, local checkout or directory workspace owns its own
  // threads, so a moved thread never leaks into another workspace's tab bar or sidebar.
  if (isDurableWorkspace(currentWorkspace) || currentWorkspace.workspaceKind !== "worktree") {
    return true;
  }
  const parentWorkspace = findWorkspace(workspaces, parentWorkspaceId);
  return Boolean(
    parentWorkspace && hasDistinctExplicitProjectMembership(currentWorkspace, parentWorkspace),
  );
}

export function resolveAgentPresentation(input: {
  agent: PresentationAgent;
  agents: ReadonlyMap<string, PresentationAgent>;
  workspaces?: Map<string, WorkspaceDescriptor>;
}): AgentPresentation {
  const own = {
    rootAgentId: input.agent.id,
    workspaceId: normalizeWorkspaceOpaqueId(input.agent.workspaceId),
  };
  if (input.agent.archivedAt) return own;
  if (input.workspaces && own.workspaceId) {
    const workspace = findWorkspace(input.workspaces, own.workspaceId);
    // Keep recovery attached to the execution workspace if it is no longer available.
    if (!workspace || workspace.archivingAt) return own;
  }

  const visited = new Set([input.agent.id]);
  let current = input.agent;
  while (current.parentAgentId) {
    const parent = input.agents.get(current.parentAgentId);
    if (!parent || parent.archivedAt) break;
    if (visited.has(parent.id)) return own;
    const currentWorkspaceId = normalizeWorkspaceOpaqueId(current.workspaceId);
    const parentWorkspaceId = normalizeWorkspaceOpaqueId(parent.workspaceId);
    if (!parentWorkspaceId) break;
    if (input.workspaces) {
      // A thread in a durable/system workspace never climbs across workspace boundaries
      // into another workspace's Sub-agents card, even if another agent spawned it.
      if (blocksCrossWorkspaceClimb(input.workspaces, currentWorkspaceId, parentWorkspaceId)) break;
      const workspace = findWorkspace(input.workspaces, parentWorkspaceId);
      if (!workspace || workspace.archivingAt) break;
    }
    visited.add(parent.id);
    current = parent;
  }
  return {
    rootAgentId: current.id,
    workspaceId: normalizeWorkspaceOpaqueId(current.workspaceId),
  };
}

const noWorkspaceContext = new Map<string, WorkspaceDescriptor>();
const presentationIndexes = new WeakMap<
  ReadonlyMap<string, PresentationAgent>,
  WeakMap<Map<string, WorkspaceDescriptor>, ReadonlyMap<string, AgentPresentation>>
>();

export function getAgentPresentationIndex(
  agents: ReadonlyMap<string, PresentationAgent>,
  workspaces?: Map<string, WorkspaceDescriptor>,
): ReadonlyMap<string, AgentPresentation> {
  const context = workspaces ?? noWorkspaceContext;
  let contexts = presentationIndexes.get(agents);
  const cached = contexts?.get(context);
  if (cached) return cached;
  const index = new Map<string, AgentPresentation>();
  for (const agent of agents.values())
    index.set(agent.id, resolveAgentPresentation({ agent, agents, workspaces }));
  if (!contexts) {
    contexts = new WeakMap();
    presentationIndexes.set(agents, contexts);
  }
  contexts.set(context, index);
  return index;
}
