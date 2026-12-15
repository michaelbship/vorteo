import type { Logger } from "pino";

import {
  AgentRunCancellationError,
  type AgentRunCancellationResult,
  type ManagedAgent,
} from "./agent-manager.js";
import type { StoredAgentRecord } from "./agent-storage.js";
import type { AgentProviderNotice } from "./agent-sdk-types.js";

export type LifecycleAgentSnapshot = Pick<ManagedAgent, "id" | "cwd" | "lifecycle" | "internal"> & {
  config?: Pick<ManagedAgent["config"], "attachedNodeIds" | "attachedNodeFingerprints">;
};

export interface LifecycleAgentManager {
  getAgent(agentId: string): LifecycleAgentSnapshot | null;
  hasInFlightRun(agentId: string): boolean;
  cancelAgentRun(
    agentId: string,
    options?: { reason: "manual" },
  ): Promise<AgentRunCancellationResult>;
  clearAgentAttention(agentId: string): Promise<void>;
  assertAgentArchiveAllowed(agentId: string): Promise<void>;
  archiveAgent(agentId: string): Promise<{ archivedAt: string }>;
  archiveSnapshot(agentId: string, archivedAt: string): Promise<StoredAgentRecord>;
  closeAgent(agentId: string): Promise<void>;
  setLabels(agentId: string, labels: Record<string, string>): Promise<void>;
  detachAgent(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }>;
  notifyAgentState(agentId: string): void;
  setAgentMode(agentId: string, modeId: string): Promise<AgentProviderNotice | null>;
  updateAgentMetadata(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
      attachedNodeIds?: string[];
      attachedNodeFingerprints?: Record<string, string>;
      primaryNodeId?: string | null;
      hostExcluded?: boolean;
    },
  ): Promise<void>;
}

export interface LifecycleAgentStorage {
  get(agentId: string): Promise<StoredAgentRecord | null>;
  upsert(record: StoredAgentRecord): Promise<void>;
}

export interface AgentLifecycleCommandDependencies {
  agentManager: LifecycleAgentManager;
  agentStorage: LifecycleAgentStorage;
  logger: Logger;
}

export interface CancelAgentRunResult {
  agent: LifecycleAgentSnapshot;
  cancelled: boolean;
}

interface RequestedAgentRunCancellation extends CancelAgentRunResult {
  cancellation: AgentRunCancellationResult;
}

async function requestAgentRunCancellation(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager" | "logger">,
  agentId: string,
  manualStop = false,
): Promise<RequestedAgentRunCancellation> {
  const { agentManager, logger } = dependencies;
  const agent = agentManager.getAgent(agentId);
  if (!agent) {
    logger.trace({ agentId }, "cancelAgentRunCommand: agent not found");
    throw new Error(`Agent ${agentId} not found`);
  }

  const hasInFlightRun = agentManager.hasInFlightRun(agentId);
  if (!hasInFlightRun && !manualStop) {
    logger.trace(
      { agentId, lifecycle: agent.lifecycle, hasInFlightRun },
      "cancelAgentRunCommand: skipping because agent is not running",
    );
    return { agent, cancelled: false, cancellation: { status: "not_running" } };
  }

  logger.debug(
    { agentId, lifecycle: agent.lifecycle, hasInFlightRun },
    "cancelAgentRunCommand: interrupting",
  );
  const startedAt = Date.now();
  const cancellation = manualStop
    ? await agentManager.cancelAgentRun(agentId, { reason: "manual" })
    : await agentManager.cancelAgentRun(agentId);
  logger.debug(
    { agentId, cancellation: cancellation.status, durationMs: Date.now() - startedAt },
    "cancelAgentRunCommand: cancelAgentRun completed",
  );

  return {
    agent,
    cancelled: cancellation.status === "settled",
    cancellation,
  };
}

export async function cancelAgentRunCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager" | "logger">,
  agentId: string,
): Promise<CancelAgentRunResult> {
  const result = await requestAgentRunCancellation(dependencies, agentId, true);
  if (result.cancellation.status === "refused") {
    dependencies.logger.warn(
      { agentId },
      "cancelAgentRunCommand: reported running but no active run was cancelled",
    );
    throw new AgentRunCancellationError(agentId, "stop");
  }

  return { agent: result.agent, cancelled: result.cancelled };
}

export interface ArchiveAgentResult {
  agentId: string;
  archivedAt: string;
  /** Null for an internal agent, which is closed and leaves no record behind. */
  record: StoredAgentRecord | null;
}

export async function archiveAgentCommand(
  dependencies: AgentLifecycleCommandDependencies,
  agentId: string,
): Promise<ArchiveAgentResult> {
  // Refuse before cancellation so a protected caller can receive the guardian response.
  await dependencies.agentManager.assertAgentArchiveAllowed(agentId);
  const liveAgent = dependencies.agentManager.getAgent(agentId);
  let record: StoredAgentRecord | null;
  if (liveAgent) {
    await requestAgentRunCancellation(dependencies, agentId);
    await dependencies.agentManager.clearAgentAttention(agentId).catch(() => undefined);
    const archived = await dependencies.agentManager.archiveAgent(agentId);
    if (liveAgent.internal) {
      return { agentId, archivedAt: archived.archivedAt, record: null };
    }
    record = await dependencies.agentStorage.get(agentId);
  } else {
    record = await archiveStoredAgent(dependencies, agentId);
  }

  if (!record) {
    throw new Error(`Agent not found in storage after archive: ${agentId}`);
  }
  if (!record.archivedAt) {
    throw new Error(`Agent missing archivedAt after archive: ${agentId}`);
  }

  return {
    agentId,
    archivedAt: record.archivedAt,
    record,
  };
}

export async function closeAgentCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager">,
  agentId: string,
): Promise<void> {
  await dependencies.agentManager.closeAgent(agentId);
}

export interface UpdateAgentResult {
  accepted: boolean;
  error: string | null;
}

function normalizeNodeUpdateFields(input: {
  attachedNodeIds?: string[];
  primaryNodeId?: string | null;
  hostExcluded?: boolean;
  repinNodeIds?: string[];
}): {
  hasNodeUpdates: boolean;
  attachedNodeIds?: string[];
  primaryNodeId?: string | null;
  hostExcluded?: boolean;
  repinNodeIds?: string[];
} {
  const repinNodeIds = input.repinNodeIds
    ? Array.from(new Set(input.repinNodeIds.map((id) => id.trim()).filter(Boolean)))
    : undefined;
  const hasRepin = Boolean(repinNodeIds && repinNodeIds.length > 0);
  const hasNodeUpdates =
    input.attachedNodeIds !== undefined ||
    input.primaryNodeId !== undefined ||
    input.hostExcluded !== undefined ||
    hasRepin;
  if (!hasNodeUpdates) return { hasNodeUpdates: false };

  const attachedNodeIds = input.attachedNodeIds
    ? Array.from(new Set(input.attachedNodeIds.map((id) => id.trim()).filter(Boolean)))
    : undefined;
  const primaryNodeId =
    input.primaryNodeId === undefined ? undefined : input.primaryNodeId?.trim() || null;

  return {
    hasNodeUpdates: true,
    ...(attachedNodeIds !== undefined ? { attachedNodeIds } : {}),
    ...(primaryNodeId !== undefined ? { primaryNodeId } : {}),
    ...(input.hostExcluded !== undefined ? { hostExcluded: input.hostExcluded } : {}),
    ...(hasRepin ? { repinNodeIds } : {}),
  };
}

interface NodeValidationResult {
  error?: string;
  attachedNodeFingerprints?: Record<string, string>;
}

async function loadExistingNodeBinding(
  agentManager: AgentLifecycleCommandDependencies["agentManager"],
  agentStorage: Pick<LifecycleAgentStorage, "get"> | undefined,
  agentId: string,
): Promise<{ attachedNodeIds: string[]; attachedNodeFingerprints: Record<string, string> }> {
  const liveAgent =
    typeof agentManager.getAgent === "function" ? agentManager.getAgent(agentId) : undefined;
  if (liveAgent?.config) {
    return {
      attachedNodeIds: [...(liveAgent.config.attachedNodeIds ?? [])],
      attachedNodeFingerprints: { ...liveAgent.config.attachedNodeFingerprints },
    };
  }
  const stored = agentStorage ? await agentStorage.get(agentId) : null;
  return {
    attachedNodeIds: [...(stored?.config?.attachedNodeIds ?? [])],
    attachedNodeFingerprints: { ...stored?.config?.attachedNodeFingerprints },
  };
}

async function validateNodeUpdateTargets(
  agentManager: AgentLifecycleCommandDependencies["agentManager"],
  agentStorage: Pick<LifecycleAgentStorage, "get"> | undefined,
  agentId: string,
  nodeFields: {
    attachedNodeIds?: string[];
    primaryNodeId?: string | null;
    repinNodeIds?: string[];
  },
  executionNodes?: {
    listNodes(): Promise<readonly { nodeId: string; fingerprint: string }[]>;
  },
): Promise<NodeValidationResult> {
  const existing = await loadExistingNodeBinding(agentManager, agentStorage, agentId);
  const existingAttachedSet = new Set(existing.attachedNodeIds);
  const effectiveAttached =
    nodeFields.attachedNodeIds !== undefined
      ? nodeFields.attachedNodeIds
      : existing.attachedNodeIds;

  if (nodeFields.primaryNodeId && !effectiveAttached.includes(nodeFields.primaryNodeId)) {
    return {
      error: `Primary node "${nodeFields.primaryNodeId}" must be one of the attached execution nodes.`,
    };
  }

  const repinSet = new Set(nodeFields.repinNodeIds ?? []);
  for (const repinId of repinSet) {
    if (!effectiveAttached.includes(repinId)) {
      return {
        error: `Cannot re-pin "${repinId}": node is not attached to this thread.`,
      };
    }
  }

  if (nodeFields.attachedNodeIds === undefined && repinSet.size === 0) {
    return {};
  }

  if (effectiveAttached.length === 0) {
    return { attachedNodeFingerprints: {} };
  }

  if (!executionNodes) {
    return { error: "Execution node registry is unavailable on this daemon." };
  }

  const registered = await executionNodes.listNodes();
  const byId = new Map(registered.map((node) => [node.nodeId, node.fingerprint]));
  const unknown = effectiveAttached.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    return {
      error: `Unknown execution node(s): ${unknown.join(", ")}`,
    };
  }

  // S-d: Preserve existing pinned fingerprints for nodes already attached so toggling
  // another node never silently accepts a replaced certificate. Only newly attached nodes
  // or nodes explicitly listed in repinNodeIds take the current registry fingerprint.
  const fingerprints: Record<string, string> = {};
  for (const id of effectiveAttached) {
    const existingPin = existing.attachedNodeFingerprints[id];
    const keepExistingPin = existingAttachedSet.has(id) && existingPin && !repinSet.has(id);
    const fp = keepExistingPin ? existingPin : byId.get(id);
    if (fp) fingerprints[id] = fp;
  }
  return { attachedNodeFingerprints: fingerprints };
}

export async function updateAgentCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager"> & {
    agentStorage?: Pick<LifecycleAgentStorage, "get">;
    executionNodes?: {
      listNodes(): Promise<readonly { nodeId: string; fingerprint: string }[]>;
    };
  },
  input: {
    agentId: string;
    name?: string;
    labels?: Record<string, string>;
    attachedNodeIds?: string[];
    primaryNodeId?: string | null;
    hostExcluded?: boolean;
    repinNodeIds?: string[];
  },
): Promise<UpdateAgentResult> {
  const title = input.name?.trim();
  const labels = input.labels && Object.keys(input.labels).length > 0 ? input.labels : undefined;
  const nodeFields = normalizeNodeUpdateFields(input);

  if (!title && !labels && !nodeFields.hasNodeUpdates) {
    return {
      accepted: false,
      error: "Nothing to update (provide name, labels, or execution node settings)",
    };
  }

  const validation = nodeFields.hasNodeUpdates
    ? await validateNodeUpdateTargets(
        dependencies.agentManager,
        dependencies.agentStorage,
        input.agentId,
        nodeFields,
        dependencies.executionNodes,
      )
    : {};
  if (validation.error) {
    return { accepted: false, error: validation.error };
  }

  const {
    hasNodeUpdates: _hasNodeUpdates,
    repinNodeIds: _repinNodeIds,
    ...nodeUpdates
  } = nodeFields;
  await dependencies.agentManager.updateAgentMetadata(input.agentId, {
    ...(title ? { title } : {}),
    ...(labels ? { labels } : {}),
    ...nodeUpdates,
    ...(validation.attachedNodeFingerprints !== undefined
      ? { attachedNodeFingerprints: validation.attachedNodeFingerprints }
      : {}),
  });

  return {
    accepted: true,
    error: null,
  };
}

export interface DetachAgentResult {
  agentId: string;
  record: StoredAgentRecord;
  live: boolean;
  previousParentAgentId: string | null;
}

export async function detachAgentCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager">,
  agentId: string,
): Promise<DetachAgentResult> {
  const result = await dependencies.agentManager.detachAgent(agentId);
  return {
    agentId,
    ...result,
  };
}

export async function setAgentModeCommand(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager">,
  input: {
    agentId: string;
    modeId: string;
  },
): Promise<{ modeId: string; notice: AgentProviderNotice | null }> {
  const notice = await dependencies.agentManager.setAgentMode(input.agentId, input.modeId);
  return { modeId: input.modeId, notice };
}

async function archiveStoredAgent(
  dependencies: Pick<AgentLifecycleCommandDependencies, "agentManager" | "agentStorage">,
  agentId: string,
): Promise<StoredAgentRecord> {
  const existing = await dependencies.agentStorage.get(agentId);
  if (!existing) {
    throw new Error(`Agent not found: ${agentId}`);
  }

  if (existing.archivedAt) {
    return existing;
  }

  const archivedAt = new Date().toISOString();
  return dependencies.agentManager.archiveSnapshot(agentId, archivedAt);
}
