import type { HostRuntimeSnapshot } from "@/runtime/host-runtime";
import { dashboardHistoryKey } from "./cache";

export type DashboardScope = { kind: "workspace"; id: string } | { kind: "thread"; id: string };

interface DirectoryWorkspace {
  archivingAt: string | null;
}

interface DirectoryThread {
  workspaceId?: string;
  archivedAt?: Date | null;
}

export interface DashboardScopeDirectory {
  workspaces?: ReadonlyMap<string, DirectoryWorkspace>;
  agents?: ReadonlyMap<string, DirectoryThread>;
  hasHydratedWorkspaces?: boolean;
  hasHydratedAgents?: boolean;
}

export interface DashboardScopeSelection {
  workspaceId: string | null;
  thread: { id: string; workspaceId: string | null } | null;
}

export const UNSCOPED_DASHBOARD: DashboardScopeSelection = { workspaceId: null, thread: null };

export function isDashboardWorkspaceActive(workspace: DirectoryWorkspace | undefined) {
  return Boolean(workspace && !workspace.archivingAt);
}

export function isDashboardThreadActive(
  agent: DirectoryThread | undefined,
  workspaceId: string | null,
  directory: DashboardScopeDirectory | undefined,
) {
  if (!agent || agent.archivedAt) return false;
  if (workspaceId !== null && agent.workspaceId !== workspaceId) return false;
  return (
    !agent.workspaceId || isDashboardWorkspaceActive(directory?.workspaces?.get(agent.workspaceId))
  );
}

export function dashboardDirectoryReady(directory: DashboardScopeDirectory | undefined) {
  return Boolean(directory?.hasHydratedWorkspaces && directory.hasHydratedAgents);
}

export function effectiveDashboardScopeSelection(
  selection: DashboardScopeSelection,
  directory: DashboardScopeDirectory | undefined,
  online: boolean,
): DashboardScopeSelection {
  // This component state is already bound to the current authorization and connection epoch.
  // A transport drop keeps the prior selection and cache without trusting a partial replica.
  if (!online) return selection;
  if (!dashboardDirectoryReady(directory)) return UNSCOPED_DASHBOARD;
  return validateDashboardScopeSelection(selection, directory);
}

export function validateDashboardScopeSelection(
  selection: DashboardScopeSelection,
  directory: DashboardScopeDirectory | undefined,
): DashboardScopeSelection {
  const { workspaceId, thread } = selection;
  if (
    workspaceId !== null &&
    !isDashboardWorkspaceActive(directory?.workspaces?.get(workspaceId))
  ) {
    return UNSCOPED_DASHBOARD;
  }
  if (!thread) return selection;
  const agent = directory?.agents?.get(thread.id);
  if (
    !isDashboardThreadActive(agent, workspaceId, directory) ||
    (agent?.workspaceId ?? null) !== thread.workspaceId
  ) {
    return { workspaceId, thread: null };
  }
  return selection;
}

export function dashboardScope(
  workspaceId: string | null,
  threadId: string | null,
): DashboardScope | null {
  if (threadId !== null) return { kind: "thread", id: threadId };
  return workspaceId === null ? null : { kind: "workspace", id: workspaceId };
}

type DashboardAuthorization = Pick<
  HostRuntimeSnapshot,
  "serverId" | "authorizationGeneration" | "connectionEpoch"
>;

export function dashboardAuthorizationIdentity(snapshot: DashboardAuthorization) {
  return [
    ...dashboardHistoryKey(snapshot.serverId),
    snapshot.authorizationGeneration,
    snapshot.connectionEpoch,
  ] as const;
}

export function scopedDashboardHistoryKey(
  snapshot: DashboardAuthorization,
  scope: DashboardScope | null,
  hours: number,
) {
  return [
    ...dashboardAuthorizationIdentity(snapshot),
    "scope",
    scope?.kind,
    scope?.id,
    hours,
  ] as const;
}
