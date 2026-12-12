import equal from "fast-deep-equal";
import type { FetchAgentsEntry } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { acceptAgentDirectoryUpdate } from "@/utils/agent-directory-update-policy";
import { buildAgentDirectoryState, type AgentDirectoryDelta } from "@/utils/agent-directory-sync";
import { derivePendingPermissionKey, normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { resolveProjectPlacement } from "@/utils/project-placement";
import { clearArchiveAgentPending } from "@/hooks/use-archive-agent";
import { queryClient } from "@/data/query-client";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import type { PendingPermission } from "@/types/shared";
import { getInitDeferred, getInitKey, rejectInitDeferred } from "@/utils/agent-initialization";
import { reduceTurnLiveness, type TurnLivenessTransition } from "@/timeline/turn-liveness";

function withoutAgent(agentId: string) {
  return <T>(current: Map<string, T>): Map<string, T> => {
    if (!current.has(agentId)) return current;
    const next = new Map(current);
    next.delete(agentId);
    return next;
  };
}

function samePendingPermissions(
  left: ReadonlyMap<string, PendingPermission>,
  right: ReadonlyMap<string, PendingPermission>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, entry] of left) if (!equal(entry, right.get(key))) return false;
  return true;
}

function mergeSnapshotTurn(previous: Agent | undefined, incoming: Agent): Agent {
  if (!previous) return incoming;
  const activeTurn =
    incoming.turn.phase === "open"
      ? { turnId: incoming.turn.turnId, startedAt: incoming.turn.startedAt }
      : null;
  const turn = reduceTurnLiveness(previous.turn, { type: "snapshot", activeTurn });
  return turn === incoming.turn ? incoming : { ...incoming, turn };
}

export class AgentStoreProjection {
  // Agents whose turn a timeline stream changed since the current read requested its first
  // page. A page may be older than that turn; every other agent's turn (one streamed before the
  // request, or the replica cache's, days old on a cold start) is no newer than the page and
  // settles from it.
  private readonly streamedTurnIds = new Set<string>();

  constructor(private readonly serverId: string) {}

  /** Starts a directory read, before it requests its first page. */
  beginRead(): void {
    this.streamedTurnIds.clear();
  }

  snapshot(): Map<string, Agent> {
    return useSessionStore.getState().sessions[this.serverId]?.agents ?? new Map();
  }

  get(agentId: string): Agent | undefined {
    const session = useSessionStore.getState().sessions[this.serverId];
    return session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
  }

  commitCached(agents: Map<string, Agent>): Map<string, Agent> {
    const merged = new Map(agents);
    for (const [agentId, agent] of this.snapshot()) merged.set(agentId, agent);
    for (const agent of merged.values()) this.publishActivity(agent);
    useSessionStore.getState().setAgents(this.serverId, merged);
    useSessionStore.getState().setHasAgentDirectorySnapshot(this.serverId, true);
    return merged;
  }

  publishActivity(agent: Agent): void {
    useSessionStore.getState().setAgentLastActivity(agent.id, agent.lastActivityAt);
  }

  accept(agent: Agent): Agent {
    let accepted = agent;
    useSessionStore.getState().setAgents(this.serverId, (current) => {
      const previous = current.get(agent.id);
      accepted = acceptAgentDirectoryUpdate(previous, mergeSnapshotTurn(previous, agent));
      if (accepted === previous) return current;
      const next = new Map(current);
      next.set(agent.id, accepted);
      return next;
    });
    return accepted;
  }

  applyDelta(delta: AgentDirectoryDelta): {
    agentId: string;
    stoppedRunning: boolean;
    agent?: Agent;
  } {
    if (delta.kind === "remove") {
      this.removeFromDirectory(delta.agentId);
      return { agentId: delta.agentId, stoppedRunning: false };
    }
    const normalized = normalizeAgentSnapshot(delta.agent, this.serverId);
    const session = useSessionStore.getState().sessions[this.serverId];
    const previous = session?.agents.get(normalized.id) ?? session?.agentDetails.get(normalized.id);
    const legacyWorkspaceId =
      previous?.workspaceId ??
      Array.from(session?.workspaces.values() ?? []).find(
        (workspace) =>
          session?.serverInfo?.features?.workspaceMultiplicity !== true &&
          workspace.workspaceDirectory === normalized.cwd,
      )?.id;
    const accepted = this.accept({
      ...normalized,
      workspaceId: normalized.workspaceId ?? legacyWorkspaceId,
      projectPlacement:
        resolveProjectPlacement({ projectPlacement: delta.project, cwd: normalized.cwd }) ??
        previous?.projectPlacement,
    });
    if (accepted.archivedAt) {
      clearArchiveAgentPending({ queryClient, serverId: this.serverId, agentId: accepted.id });
    }
    this.replacePendingPermissions(accepted);
    useSessionStore.getState().setAgentLastActivity(accepted.id, accepted.lastActivityAt);
    return {
      agentId: accepted.id,
      stoppedRunning: previous?.turn.phase === "open" && accepted.turn.phase === "idle",
      agent: accepted,
    };
  }

  /**
   * Applies one page of an unfinished fetch as upserts. An agent whose turn the timeline stream
   * opened or closed during the read keeps it: the page may be older, and the agent update that
   * would correct it waits with the read; the completing commit merges the turn instead.
   */
  upsertFetched(entries: FetchAgentsEntry[]): Array<{ previous?: Agent; agent: Agent }> {
    const { agents: fetched, pendingPermissions } = buildAgentDirectoryState({
      serverId: this.serverId,
      entries,
    });
    const store = useSessionStore.getState();
    const accepted: Array<{ previous?: Agent; agent: Agent }> = [];
    store.setAgents(this.serverId, (current) => {
      let next: Map<string, Agent> | null = null;
      for (const [agentId, fetchedAgent] of fetched) {
        const existing = current.get(agentId);
        const merged =
          existing && this.streamedTurnIds.has(agentId)
            ? { ...fetchedAgent, turn: existing.turn }
            : mergeSnapshotTurn(existing, fetchedAgent);
        const agent = existing && equal(existing, merged) ? existing : merged;
        accepted.push({ previous: existing, agent });
        if (agent === existing) continue;
        next ??= new Map(current);
        next.set(agentId, agent);
      }
      return next ?? current;
    });
    for (const { agent } of accepted) {
      if (agent.archivedAt) {
        clearArchiveAgentPending({ queryClient, serverId: this.serverId, agentId: agent.id });
      }
      this.publishActivity(agent);
    }
    store.setAgentDetails(this.serverId, (previous) => {
      let next: Map<string, Agent> | null = null;
      for (const agentId of fetched.keys()) {
        if (!previous.has(agentId)) continue;
        next ??= new Map(previous);
        next.delete(agentId);
      }
      return next ?? previous;
    });
    store.setPendingPermissions(this.serverId, (current) => {
      const next = new Map(current);
      for (const [key, entry] of current) if (fetched.has(entry.agentId)) next.delete(key);
      for (const [key, entry] of pendingPermissions) next.set(key, entry);
      return samePendingPermissions(current, next) ? current : next;
    });
    store.setHasAgentDirectorySnapshot(this.serverId, true);
    return accepted;
  }

  replaceFetched(entries: FetchAgentsEntry[]): Map<string, Agent> {
    const { agents: fetched, pendingPermissions } = buildAgentDirectoryState({
      serverId: this.serverId,
      entries,
    });
    const store = useSessionStore.getState();
    const current = store.sessions[this.serverId]?.agents ?? new Map<string, Agent>();
    let agents = new Map<string, Agent>();
    let unchanged = fetched.size === current.size;
    for (const [agentId, fetchedAgent] of fetched) {
      const existing = current.get(agentId);
      const merged = mergeSnapshotTurn(existing, fetchedAgent);
      const agent = existing && equal(existing, merged) ? existing : merged;
      agents.set(agentId, agent);
      if (agent !== existing) unchanged = false;
      if (fetchedAgent.archivedAt) {
        clearArchiveAgentPending({ queryClient, serverId: this.serverId, agentId });
      }
    }
    // Pages already painted these agents; an identical directory keeps the store untouched.
    if (unchanged) agents = current;
    store.setAgents(this.serverId, agents);
    store.setAgentDetails(this.serverId, (previous) => {
      let next: Map<string, Agent> | null = null;
      for (const agentId of agents.keys()) {
        if (!previous.has(agentId)) continue;
        next ??= new Map(previous);
        next.delete(agentId);
      }
      return next ?? previous;
    });
    store.setAgentLastActivityBatch(
      new Map(Array.from(agents.values(), (agent) => [agent.id, agent.lastActivityAt])),
    );
    store.setPendingPermissions(this.serverId, (previous) =>
      samePendingPermissions(previous, pendingPermissions) ? previous : new Map(pendingPermissions),
    );
    store.setHasHydratedAgents(this.serverId, true);
    this.streamedTurnIds.clear();
    return agents;
  }

  replacePendingPermissions(agent: Agent): void {
    const current = useSessionStore.getState().sessions[this.serverId]?.pendingPermissions;
    const pending = new Map(current);
    const previous: PendingPermission[] = [];
    for (const [key, entry] of pending) {
      if (entry.agentId !== agent.id) continue;
      previous.push(entry);
      pending.delete(key);
    }
    const retained = pending.size;
    for (const request of agent.pendingPermissions) {
      const key = derivePendingPermissionKey(agent.id, request);
      pending.set(key, { key, agentId: agent.id, request });
    }
    // Every agent update lands here, and a store write runs every selector. The key does not
    // cover a request's content, so unchanged means the same entries in the same order.
    if (current && equal(previous, Array.from(pending.values()).slice(retained))) return;
    useSessionStore.getState().setPendingPermissions(this.serverId, pending);
  }

  removeFromDirectory(agentId: string): void {
    const store = useSessionStore.getState();
    const removeKey = withoutAgent(agentId);
    clearArchiveAgentPending({ queryClient, serverId: this.serverId, agentId });
    store.setAgents(this.serverId, removeKey);
    store.setAgentDetails(this.serverId, removeKey);
    store.setQueuedMessages(this.serverId, removeKey);
    store.setInitializingAgents(this.serverId, removeKey);
    store.setPendingPermissions(this.serverId, (current) => {
      const next = new Map(current);
      for (const [key, pending] of next) if (pending.agentId === agentId) next.delete(key);
      return next.size === current.size ? current : next;
    });
    useSessionStore.setState((state) => {
      if (!state.agentLastActivity.has(agentId)) return state;
      const agentLastActivity = new Map(state.agentLastActivity);
      agentLastActivity.delete(agentId);
      return { ...state, agentLastActivity };
    });
    useDraftStore.getState().clearDraftInput({
      draftKey: buildDraftStoreKey({ serverId: this.serverId, agentId }),
    });
    const initKey = getInitKey(this.serverId, agentId);
    if (getInitDeferred(initKey)) {
      rejectInitDeferred(initKey, new Error("Agent was removed during initialization"));
    }
  }

  remove(agentId: string): void {
    this.removeFromDirectory(agentId);
    // Only entity deletion destroys the transcript. A filtered active-list
    // response can arrive after a fresh history response for an archived agent.
    useSessionStore.getState().evictAgentTimeline(this.serverId, [agentId]);
  }

  archive(agentId: string, archivedAt: string): Agent | null {
    let archived: Agent | null = null;
    useSessionStore.getState().setAgents(this.serverId, (current) => {
      const agent = current.get(agentId);
      if (!agent) return current;
      archived = {
        ...agent,
        turn: { phase: "idle", cancellationRequestId: null },
        archivedAt: new Date(archivedAt),
      };
      const next = new Map(current);
      next.set(agentId, archived);
      return next;
    });
    return archived;
  }

  applyTurn(
    agentId: string,
    transition: TurnLivenessTransition | readonly TurnLivenessTransition[],
  ): Agent | null {
    const transitions = Array.isArray(transition) ? transition : [transition];
    let accepted: Agent | null = null;
    useSessionStore.getState().setAgents(this.serverId, (current) => {
      const agent = current.get(agentId);
      if (!agent) return current;
      const turn = transitions.reduce(reduceTurnLiveness, agent.turn);
      if (turn === agent.turn) return current;
      accepted = { ...agent, turn };
      const next = new Map(current);
      next.set(agentId, accepted);
      return next;
    });
    if (accepted) this.streamedTurnIds.add(agentId);
    return accepted;
  }
}
