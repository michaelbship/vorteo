import type pino from "pino";
import type {
  AgentSnapshotPayload,
  ProjectPlacementPayload,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "../../messages.js";
import type { ManagedAgent } from "../../agent/agent-manager.js";
import type { StoredAgentRecord } from "../../agent/agent-storage.js";
import {
  projectAgentSnapshotSummary,
  resolveEffectiveThinkingOptionId,
  toAgentPayload,
} from "../../agent/agent-projections.js";

type AgentUpdatePayload = Extract<SessionOutboundMessage, { type: "agent_update" }>["payload"];
type AgentUpdatesFilter = NonNullable<
  Extract<SessionInboundMessage, { type: "fetch_agents_request" }>["filter"]
>;
type AgentDirectoryProjection = "full" | "summary";

interface AgentUpdatesSubscriptionState {
  subscriptionId: string;
  emit: (message: SessionOutboundMessage) => void;
  syncEnabled: boolean;
  projection: AgentDirectoryProjection;
  filter?: AgentUpdatesFilter;
  isProviderVisible: (provider: string) => boolean;
  isBootstrapping: boolean;
  pendingUpdatesByAgentId: Map<string, AgentUpdatePayload>;
}

/** Owns filtered agent snapshots and live updates for independent observers. */
export interface AgentUpdatesService {
  beginSubscription(input: {
    subscriptionId: string;
    isProviderVisible?: (provider: string) => boolean;
    emit?: (message: SessionOutboundMessage) => void;
    filter?: AgentUpdatesFilter;
    syncEnabled?: boolean;
    projection?: AgentDirectoryProjection;
  }): void;
  flushBootstrapped(
    subscriptionId: string,
    options?: { snapshotUpdatedAtByAgentId?: Map<string, number> },
  ): void;
  clearSubscription(subscriptionId: string): void;
  hasSubscription(): boolean;
  includesLiveAgent(agent: ManagedAgent, subscriptionIds?: ReadonlySet<string>): Promise<boolean>;
  forwardLiveAgent(agent: ManagedAgent): Promise<void>;
  /**
   * Sends a live agent to the given subscriptions only, without workspace updates and without a
   * directory sequence number.
   */
  refreshLiveAgent(agent: ManagedAgent, subscriptionIds: ReadonlySet<string>): Promise<void>;
  emitStoredRecord(record: StoredAgentRecord): Promise<AgentSnapshotPayload>;
  removeAgent(agentId: string): Promise<void>;
  dispose(): void;
}

export interface AgentUpdatesServiceDeps {
  includesWorkspace?(agent: AgentSnapshotPayload, includeBackground?: boolean): Promise<boolean>;
  emit(message: SessionOutboundMessage): void;
  enrichAgentPayload(payload: AgentSnapshotPayload): Promise<AgentSnapshotPayload>;
  buildStoredAgentPayload(record: StoredAgentRecord): AgentSnapshotPayload;
  /** Re-reads current authoritative badge counts at the ordered publication boundary. */
  refreshPayloadCounts?(payload: AgentSnapshotPayload): void;
  isProviderVisibleToClient(provider: string): boolean;
  buildProjectPlacementForWorkspaceId(workspaceId: string): Promise<ProjectPlacementPayload | null>;
  emitWorkspaceUpdateForWorkspaceId(workspaceId: string): Promise<void>;
  sequenceAgentUpdate<T extends AgentUpdatePayload>(
    payload: T,
    agent: AgentSnapshotPayload | null,
    project: ProjectPlacementPayload | null,
    agentId: string,
    includeSequence: boolean,
    includeBackground?: boolean,
  ): T;
  logger: pino.Logger;
}

function agentThinkingOptionMatchesFilter(
  agent: AgentSnapshotPayload,
  filter: AgentUpdatesFilter,
): boolean {
  if (filter.thinkingOptionId === undefined) {
    return true;
  }
  const expectedThinkingOptionId = resolveEffectiveThinkingOptionId({
    configuredThinkingOptionId: filter.thinkingOptionId ?? null,
  });
  const resolvedThinkingOptionId =
    agent.effectiveThinkingOptionId ??
    resolveEffectiveThinkingOptionId({
      runtimeInfo: agent.runtimeInfo,
      configuredThinkingOptionId: agent.thinkingOptionId ?? null,
    });
  return resolvedThinkingOptionId === expectedThinkingOptionId;
}

function matchesAgentStructuralFilter(
  agent: AgentSnapshotPayload,
  project: ProjectPlacementPayload,
  filter: AgentUpdatesFilter,
): boolean {
  if (filter.statuses && filter.statuses.length > 0) {
    const statuses = new Set(filter.statuses);
    if (!statuses.has(agent.status)) {
      return false;
    }
  }

  if (typeof filter.requiresAttention === "boolean") {
    const requiresAttention = agent.requiresAttention ?? false;
    if (requiresAttention !== filter.requiresAttention) {
      return false;
    }
  }

  if (filter.projectKeys && filter.projectKeys.length > 0) {
    const projectKeys = new Set(filter.projectKeys.filter((item) => item.trim().length > 0));
    if (projectKeys.size > 0 && !projectKeys.has(project.projectKey)) {
      return false;
    }
  }
  return true;
}

/**
 * Pure predicate shared by the live subscription stream and the snapshot listing
 * pager: does an agent (with its resolved project placement) satisfy a
 * `fetch_agents` filter?
 */
export function matchesAgentUpdatesFilter(input: {
  agent: AgentSnapshotPayload;
  project: ProjectPlacementPayload;
  filter?: AgentUpdatesFilter;
}): boolean {
  const { agent, project, filter } = input;

  if (filter?.labels) {
    const matchesLabels = Object.entries(filter.labels).every(
      ([key, value]) => agent.labels[key] === value,
    );
    if (!matchesLabels) {
      return false;
    }
  }

  const includeArchived = filter?.includeArchived ?? false;
  if (!includeArchived && agent.archivedAt) {
    return false;
  }

  if (agent.internal && filter?.includeInternal !== true) {
    return false;
  }

  if (filter && !agentThinkingOptionMatchesFilter(agent, filter)) {
    return false;
  }

  if (filter && !matchesAgentStructuralFilter(agent, project, filter)) {
    return false;
  }

  return true;
}

function agentUpdateTargetId(update: AgentUpdatePayload): string {
  return update.kind === "remove" ? update.agentId : update.agent.id;
}

export function createAgentUpdatesService(deps: AgentUpdatesServiceDeps): AgentUpdatesService {
  const subscriptions = new Map<string, AgentUpdatesSubscriptionState>();
  const liveAgentUpdateTails = new Map<string, Promise<void>>();
  const sequence = <T extends AgentUpdatePayload>(
    sub: AgentUpdatesSubscriptionState,
    payload: T,
    agent: AgentSnapshotPayload | null,
    project: ProjectPlacementPayload | null,
    agentId: string,
  ) =>
    deps.sequenceAgentUpdate(
      payload,
      agent,
      project,
      agentId,
      sub.syncEnabled === true,
      sub.filter?.includeBackground,
    );

  function bufferOrEmit(sub: AgentUpdatesSubscriptionState, payload: AgentUpdatePayload): void {
    if (subscriptions.get(sub.subscriptionId) !== sub) return;
    if (payload.kind === "upsert" && !sub.isProviderVisible(payload.agent.provider)) {
      return;
    }
    if (sub.isBootstrapping) {
      sub.pendingUpdatesByAgentId.set(agentUpdateTargetId(payload), payload);
      return;
    }

    sub.emit({ type: "agent_update", payload });
  }

  function beginSubscription(input: {
    subscriptionId: string;
    isProviderVisible?: (provider: string) => boolean;
    emit?: (message: SessionOutboundMessage) => void;
    filter?: AgentUpdatesFilter;
    syncEnabled?: boolean;
    projection?: AgentDirectoryProjection;
  }): void {
    subscriptions.set(input.subscriptionId, {
      ...input,
      emit: input.emit ?? deps.emit,
      syncEnabled: input.syncEnabled ?? false,
      projection: input.projection ?? "full",
      isProviderVisible: input.isProviderVisible ?? deps.isProviderVisibleToClient,
      isBootstrapping: true,
      pendingUpdatesByAgentId: new Map(),
    });
  }

  function flushBootstrapped(
    subscriptionId: string,
    options?: { snapshotUpdatedAtByAgentId?: Map<string, number> },
  ): void {
    const sub = subscriptions.get(subscriptionId);
    if (!sub?.isBootstrapping) return;
    sub.isBootstrapping = false;
    const pending = Array.from(sub.pendingUpdatesByAgentId.values());
    sub.pendingUpdatesByAgentId.clear();
    for (const payload of pending) {
      if (payload.kind === "upsert") {
        const snapshotUpdatedAt = options?.snapshotUpdatedAtByAgentId?.get(payload.agent.id);
        if (
          snapshotUpdatedAt !== undefined &&
          Date.parse(payload.agent.updatedAt) < snapshotUpdatedAt
        )
          continue;
      }
      bufferOrEmit(sub, payload);
    }
  }

  function clearSubscription(subscriptionId: string): void {
    subscriptions.delete(subscriptionId);
  }

  function hasSubscription(): boolean {
    return subscriptions.size > 0;
  }

  async function includesLiveAgent(
    agent: ManagedAgent,
    subscriptionIds?: ReadonlySet<string>,
  ): Promise<boolean> {
    const observers = [...subscriptions.values()].filter(
      (sub) => !subscriptionIds || subscriptionIds.has(sub.subscriptionId),
    );
    if (observers.length === 0) return false;
    const payload = await deps.enrichAgentPayload(toAgentPayload(agent));
    const project = payload.workspaceId
      ? await deps.buildProjectPlacementForWorkspaceId(payload.workspaceId)
      : null;
    const backgroundVisible = await Promise.all(
      observers.map(
        (sub) => deps.includesWorkspace?.(payload, sub.filter?.includeBackground) ?? true,
      ),
    );
    return (
      project !== null &&
      observers.some(
        (sub, index) =>
          backgroundVisible[index] &&
          sub.isProviderVisible(payload.provider) &&
          matchesAgentUpdatesFilter({ agent: payload, project, filter: sub.filter }),
      )
    );
  }

  async function publishPayload(payload: AgentSnapshotPayload): Promise<AgentSnapshotPayload> {
    const observers = [...subscriptions.values()];
    if (observers.length === 0) {
      deps.refreshPayloadCounts?.(payload);
      return payload;
    }
    const project = payload.workspaceId
      ? await deps.buildProjectPlacementForWorkspaceId(payload.workspaceId)
      : null;
    let latestPayload = payload;
    for (const sub of observers) {
      const matches =
        project &&
        ((await deps.includesWorkspace?.(payload, sub.filter?.includeBackground)) ?? true) &&
        matchesAgentUpdatesFilter({ agent: payload, project, filter: sub.filter });
      const currentPayload = deps.refreshPayloadCounts ? { ...payload } : payload;
      deps.refreshPayloadCounts?.(currentPayload);
      latestPayload = currentPayload;
      const projectedAgent =
        matches && sub.projection === "summary"
          ? projectAgentSnapshotSummary(currentPayload)
          : currentPayload;
      bufferOrEmit(
        sub,
        sequence(
          sub,
          matches
            ? { kind: "upsert", agent: projectedAgent, project }
            : { kind: "remove", agentId: currentPayload.id },
          currentPayload,
          project,
          currentPayload.id,
        ),
      );
    }
    return latestPayload;
  }

  async function emitStoredRecord(record: StoredAgentRecord): Promise<AgentSnapshotPayload> {
    let published: AgentSnapshotPayload | null = null;
    await enqueueAgentUpdate(record.id, async () => {
      const payload = deps.buildStoredAgentPayload(record);
      published = await publishPayload(payload);
    });
    return published ?? deps.buildStoredAgentPayload(record);
  }

  async function emitLiveAgentUpdate(payload: AgentSnapshotPayload): Promise<void> {
    try {
      if (hasSubscription()) await publishPayload(await deps.enrichAgentPayload(payload));
      if (payload.workspaceId) await deps.emitWorkspaceUpdateForWorkspaceId(payload.workspaceId);
    } catch (error) {
      deps.logger.error({ err: error }, "Failed to emit agent update");
    }
  }

  function enqueueAgentUpdate(
    agentId: string,
    emitUpdate: () => void | Promise<void>,
  ): Promise<void> {
    const previous = liveAgentUpdateTails.get(agentId) ?? Promise.resolve();
    const next = previous.then(emitUpdate);
    let settled: Promise<void>;
    const cleanup = () => {
      if (liveAgentUpdateTails.get(agentId) === settled) {
        liveAgentUpdateTails.delete(agentId);
      }
    };
    settled = next.then(cleanup, cleanup);
    liveAgentUpdateTails.set(agentId, settled);
    return next;
  }

  function forwardLiveAgent(agent: ManagedAgent): Promise<void> {
    if (!hasSubscription()) {
      const workspaceId = agent.workspaceId;
      return workspaceId
        ? enqueueAgentUpdate(agent.id, async () => {
            try {
              await deps.emitWorkspaceUpdateForWorkspaceId(workspaceId);
            } catch (error) {
              deps.logger.error({ err: error }, "Failed to emit workspace update");
            }
          })
        : Promise.resolve();
    }
    const payload = toAgentPayload(agent);
    return enqueueAgentUpdate(payload.id, () => emitLiveAgentUpdate(payload));
  }

  function refreshLiveAgent(
    agent: ManagedAgent,
    subscriptionIds: ReadonlySet<string>,
  ): Promise<void> {
    if (subscriptionIds.size === 0) return Promise.resolve();
    const payload = toAgentPayload(agent);
    return enqueueAgentUpdate(payload.id, async () => {
      try {
        const enriched = await deps.enrichAgentPayload(payload);
        const project = enriched.workspaceId
          ? await deps.buildProjectPlacementForWorkspaceId(enriched.workspaceId)
          : null;
        if (!project) return;
        for (const sub of subscriptions.values()) {
          if (!subscriptionIds.has(sub.subscriptionId)) continue;
          const matches =
            ((await deps.includesWorkspace?.(enriched, sub.filter?.includeBackground)) ?? true) &&
            matchesAgentUpdatesFilter({ agent: enriched, project, filter: sub.filter });
          if (!matches) continue;
          // Not sequenced: the agent directory is shared with every subscription, and a sequence
          // number only these subscriptions saw would let another one's sync cursor skip over it.
          // Clients apply an update without a sequence and leave their cursor where it is.
          const currentEnriched = deps.refreshPayloadCounts ? { ...enriched } : enriched;
          deps.refreshPayloadCounts?.(currentEnriched);
          const projected =
            sub.projection === "summary"
              ? projectAgentSnapshotSummary(currentEnriched)
              : currentEnriched;
          bufferOrEmit(sub, { kind: "upsert", agent: projected, project });
        }
      } catch (error) {
        deps.logger.error({ err: error }, "Failed to refresh agent");
      }
    });
  }

  function removeAgent(agentId: string): Promise<void> {
    return enqueueAgentUpdate(agentId, () => {
      for (const sub of subscriptions.values()) {
        bufferOrEmit(sub, sequence(sub, { kind: "remove", agentId }, null, null, agentId));
      }
    });
  }

  function dispose(): void {
    subscriptions.clear();
  }

  return {
    beginSubscription,
    flushBootstrapped,
    clearSubscription,
    hasSubscription,
    includesLiveAgent,
    forwardLiveAgent,
    refreshLiveAgent,
    emitStoredRecord,
    removeAgent,
    dispose,
  };
}
