import type { WorkspaceDescriptor } from "@/stores/session-store";

export const SYSTEM_MANAGED_EXPLANATION = "Managed by Vorteo System";
export const SYSTEM_PROJECT_TITLE = "Vorteo System";

type SystemFields = Pick<WorkspaceDescriptor, "projectSystem" | "systemMembership">;

/** Membership markers count only on a host that advertises the System project. */
export function systemWorkspaceKind(
  workspace: SystemFields | null | undefined,
  supported: boolean,
): "managed" | "operator" | null {
  if (!supported || !workspace?.projectSystem) return null;
  return workspace.systemMembership ? "managed" : "operator";
}

export function isSystemManagedWorkspace(
  workspace: SystemFields | null | undefined,
  supported: boolean,
): boolean {
  return systemWorkspaceKind(workspace, supported) === "managed";
}

/** System roles that Project Factory adopts on Vorteo System without overwriting systemMembership. */
export function fallbackFactoryRoleForSystemRole(
  role: string | null | undefined,
): "factory-mechanic" | "factory-builds" | null {
  if (role === "optimization-runner") return "factory-mechanic";
  if (role === "builds-runner") return "factory-builds";
  return null;
}

export function isSystemFactoryRole(role: string | null | undefined): boolean {
  return fallbackFactoryRoleForSystemRole(role) !== null;
}
