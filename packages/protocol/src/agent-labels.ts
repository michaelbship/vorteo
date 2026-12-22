import type { AgentAddress } from "./addresses.js";
export const PARENT_SERVER_ID_LABEL = "paseo.parent-server-id";
export const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";
export const MIGRATED_FROM_DEV_LABEL = "vorteo.migrated-from-dev";
export const MIGRATED_DEV_CONTINUE_NOTICED_LABEL = "vorteo.migrated-from-dev-noticed";
/**
 * The sidebar folder a thread is filed in. Reserved: only the Host and the owner's app set it.
 * Blank means the top level, by choice. Absent means nobody filed the thread: the folder sidebar
 * then files it by rule (`resolveThreadTreeFolder`).
 */
export const THREAD_FOLDER_ID_LABEL = "vorteo.folder-id";
export const THREAD_FOLDER_ID_MAX_LENGTH = 200;
const OPEN_AGENT_TAB_LABEL_PREFIX = "paseo.open-agent-tab.";

export function getOpenAgentTabLabel(clientId: string): string {
  return `${OPEN_AGENT_TAB_LABEL_PREFIX}${clientId}`;
}

export function isOpenAgentTabLabel(label: string): boolean {
  return label.startsWith(OPEN_AGENT_TAB_LABEL_PREFIX);
}

export interface AgentLabelSource {
  labels?: Record<string, unknown> | null;
}

export function getParentAgentIdFromLabels(labels: Record<string, unknown> | null | undefined) {
  const parentAgentId = labels?.[PARENT_AGENT_ID_LABEL];
  return typeof parentAgentId === "string" && parentAgentId.trim().length > 0
    ? parentAgentId.trim()
    : null;
}

/**
 * The folder label as stored, trimmed: an id, `""` for a thread put at the top level, or
 * `undefined` when the thread carries no folder label at all.
 */
export function getThreadFolderLabel(
  labels: Record<string, unknown> | null | undefined,
): string | undefined {
  const folderId = labels?.[THREAD_FOLDER_ID_LABEL];
  return typeof folderId === "string" ? folderId.trim() : undefined;
}

/** The folder id a thread's labels name, or null when they name none. The folder may be gone. */
export function getThreadFolderId(
  labels: Record<string, unknown> | null | undefined,
): string | null {
  return getThreadFolderLabel(labels) || null;
}

export function isDelegatedAgent(agent: AgentLabelSource): boolean {
  return getParentAgentIdFromLabels(agent.labels) !== null;
}

export function isMigratedFromDevAgent(agent: AgentLabelSource): boolean {
  return agent.labels?.[MIGRATED_FROM_DEV_LABEL] === "true";
}

export function hasOpenAgentTab(labels: Record<string, unknown> | null | undefined): boolean {
  return Object.entries(labels ?? {}).some(
    ([label, value]) => isOpenAgentTabLabel(label) && value === "true",
  );
}

// Absent parent server label means the same host.
export function getParentAddressFromLabels(
  labels: Record<string, unknown> | null | undefined,
  serverId: string,
): AgentAddress | null {
  const agentId = getParentAgentIdFromLabels(labels);
  if (!agentId) return null;
  const parentServerId = labels?.[PARENT_SERVER_ID_LABEL];
  return {
    serverId:
      typeof parentServerId === "string" && parentServerId.trim()
        ? parentServerId.trim()
        : serverId,
    agentId,
  };
}
export function parentAddressLabels(parent: AgentAddress): Record<string, string> {
  return { [PARENT_AGENT_ID_LABEL]: parent.agentId, [PARENT_SERVER_ID_LABEL]: parent.serverId };
}
