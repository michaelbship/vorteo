import type { FetchAgentsEntry } from "@getpaseo/client/internal/daemon-client";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { clearArchiveAgentPending } from "@/hooks/use-archive-agent";
import { queryClient } from "@/data/query-client";
import type { Agent } from "@/stores/session-store";
import { normalizeAgentSnapshot, projectAgentSnapshot } from "@/utils/agent-snapshots";
import { type AgentDirectoryDelta } from "@/utils/agent-directory-sync";
import { reconcileAgentDirectory } from "@/utils/agent-directory-reconciliation";
import { resolveProjectPlacement } from "@/utils/project-placement";
import { applyLegacyDaemonWorkspaceOwnership } from "@/workspace/legacy-daemon-workspaces";
import type { DirectoryReplicaMutation } from "@/runtime/replica-cache";
import type { TurnLivenessTransition } from "@/timeline/turn-liveness";
import { AgentStoreProjection } from "./internal/agent-store";

// A member hydrated from its timeline or restored from the replica cache carries
// no placement. Every other path in this flow derives one from the working
// directory, so this one does too; returning nothing here would drop the member
// from the merged directory and delete the conversation on the next catch-up.
function projectAgentDirectoryEntry(agent: Agent): FetchAgentsEntry {
  return {
    agent: {
      ...projectAgentSnapshot(agent),
      // The wire projection leaves these out; an unchanged agent keeps what its read gave.
      ...(agent.defaultModelId ? { defaultModelId: agent.defaultModelId } : {}),
      ...(agent.hosted !== undefined ? { hosted: agent.hosted } : {}),
    },
    project: resolveProjectPlacement({ projectPlacement: agent.projectPlacement, cwd: agent.cwd }),
  };
}

export interface AgentLifecycleToken {
  readonly agentId: string;
  readonly version: number;
}

export class AgentDirectoryReplica {
  private readonly lifecycleVersions = new Map<string, number>();
  private readonly members = new Set<string>();
  private readonly pendingCacheReads = new Set<string>();
  // Agents painted from the cache without their runtime state, until a read or update replaces
  // them. Their rows already hold the complete agent, so writing them back would lose it.
  private readonly leanIds = new Set<string>();
  private readonly storeProjection: AgentStoreProjection;
  private readonly persist: (mutations: readonly DirectoryReplicaMutation[]) => void;

  constructor(
    private readonly serverId: string,
    private readonly onStoppedRunning: (agentId: string) => void,
    persist: (mutations: readonly DirectoryReplicaMutation[]) => void,
  ) {
    this.storeProjection = new AgentStoreProjection(serverId);
    this.persist = (mutations) => {
      const kept = mutations.filter(
        (mutation) => mutation.type === "delete" || !this.leanIds.has(mutation.id),
      );
      if (kept.length > 0) persist(kept);
    };
  }

  captureTimeline(agentId: string): AgentLifecycleToken {
    return { agentId, version: this.lifecycleVersions.get(agentId) ?? 0 };
  }

  snapshot(): Map<string, Agent> {
    return this.storeProjection.snapshot();
  }

  /** Starts a directory read, before it requests its first page. */
  beginRead(): void {
    this.storeProjection.beginRead();
  }

  /** The agents a read or update has given in full, without lean ones painted from the cache. */
  confirmedSnapshot(): Map<string, Agent> {
    const agents = this.storeProjection.snapshot();
    if (this.leanIds.size === 0) return agents;
    return new Map([...agents].filter(([agentId]) => !this.leanIds.has(agentId)));
  }

  captureCache(agentId: string): AgentLifecycleToken {
    this.pendingCacheReads.add(agentId);
    return this.captureTimeline(agentId);
  }

  commitCached(agents: Map<string, Agent>): void {
    for (const agentId of agents.keys()) {
      if (!this.storeProjection.snapshot().has(agentId)) this.leanIds.add(agentId);
    }
    const merged = this.storeProjection.commitCached(agents);
    this.members.clear();
    for (const agentId of merged.keys()) {
      this.members.add(agentId);
    }
  }

  commitCachedAgent(token: AgentLifecycleToken, agent: Agent): boolean {
    this.pendingCacheReads.delete(token.agentId);
    if (token.version !== (this.lifecycleVersions.get(token.agentId) ?? 0)) return false;
    if (this.members.has(agent.id)) return false;
    this.members.add(agent.id);
    this.leanIds.add(agent.id);
    this.storeProjection.accept(agent);
    this.storeProjection.publishActivity(agent);
    return true;
  }

  submitTimelineAgent(token: AgentLifecycleToken, payload: AgentSnapshotPayload): boolean {
    if (token.version !== (this.lifecycleVersions.get(token.agentId) ?? 0)) {
      return false;
    }
    const existing = this.storeProjection.get(token.agentId);
    const timelineAgent = applyLegacyDaemonWorkspaceOwnership({
      serverId: this.serverId,
      agent: normalizeAgentSnapshot(payload, this.serverId),
    });
    const normalized: Agent = {
      ...timelineAgent,
      projectPlacement: timelineAgent.projectPlacement ?? existing?.projectPlacement,
    };
    const accepted = this.storeProjection.accept(normalized);
    this.members.add(accepted.id);
    this.confirm(accepted, payload.updatedAt);
    this.storeProjection.replacePendingPermissions(accepted);
    this.storeProjection.publishActivity(accepted);
    if (accepted.archivedAt) {
      clearArchiveAgentPending({ queryClient, serverId: this.serverId, agentId: accepted.id });
    }
    this.persist([this.agentUpsert(accepted)]);
    return true;
  }

  applyDelta(delta: AgentDirectoryDelta): void {
    const before = this.members.has(delta.kind === "remove" ? delta.agentId : delta.agent.id);
    const result = this.storeProjection.applyDelta(delta);
    if (delta.kind === "remove") this.leanIds.delete(delta.agentId);
    else if (result.agent) this.confirm(result.agent, delta.agent.updatedAt);
    if (delta.kind === "remove") {
      this.members.delete(delta.agentId);
      this.advance(delta.agentId);
    } else {
      this.members.add(delta.agent.id);
      if (!before) this.advance(delta.agent.id);
    }
    if (result.stoppedRunning) this.onStoppedRunning(result.agentId);
    this.persist(
      result.agent
        ? [this.agentUpsert(result.agent)]
        : [{ kind: "agent", type: "delete", id: result.agentId }],
    );
  }

  accept(agent: Agent): Agent {
    const accepted = this.storeProjection.accept(agent);
    this.members.add(accepted.id);
    this.persist([this.agentUpsert(accepted)]);
    return accepted;
  }

  /**
   * Paints one page of an unfinished fetch on top of the live updates buffered so far.
   * Agents missing from the directory are removed only by `commitSnapshot` after the last page.
   */
  commitPage(entries: FetchAgentsEntry[], deltas: readonly AgentDirectoryDelta[]): void {
    const pageIds = new Set(entries.map((entry) => entry.agent.id));
    const reconciled = reconcileAgentDirectory({ snapshot: entries, deltas }).filter((entry) =>
      pageIds.has(entry.agent.id),
    );
    for (const { previous, agent } of this.storeProjection.upsertFetched(reconciled)) {
      this.leanIds.delete(agent.id);
      if (!this.members.has(agent.id)) {
        this.members.add(agent.id);
        this.advance(agent.id);
      }
      if (previous?.turn.phase === "open" && agent.turn.phase === "idle") {
        this.onStoppedRunning(agent.id);
      }
    }
  }

  /** Writes the agent rows a `commitSnapshot(..., false)` skipped; `previousIds` preceded it. */
  persistSnapshot(previousIds: ReadonlySet<string>): void {
    this.persist(this.snapshotRows(previousIds, this.storeProjection.snapshot()));
  }

  commitSnapshot(
    entries: FetchAgentsEntry[],
    deltas: readonly AgentDirectoryDelta[],
    persist = true,
  ): Map<string, Agent> {
    const previous = this.storeProjection.snapshot();
    const reconciled = reconcileAgentDirectory({ snapshot: entries, deltas });
    const nextIds = new Set(reconciled.map((entry) => entry.agent.id));
    for (const agentId of this.pendingCacheReads) {
      if (!nextIds.has(agentId)) this.advance(agentId);
    }
    for (const agentId of this.members) {
      if (!nextIds.has(agentId)) this.advance(agentId);
    }
    for (const agentId of nextIds) {
      if (!this.members.has(agentId)) this.advance(agentId);
    }
    for (const agentId of previous.keys()) {
      if (!nextIds.has(agentId)) this.storeProjection.removeFromDirectory(agentId);
    }
    this.members.clear();
    this.pendingCacheReads.clear();
    this.leanIds.clear();
    for (const agentId of nextIds) this.members.add(agentId);
    const agents = this.storeProjection.replaceFetched(reconciled);
    for (const [agentId, previousAgent] of previous) {
      if (previousAgent.turn.phase === "open" && agents.get(agentId)?.turn.phase === "idle") {
        this.onStoppedRunning(agentId);
      }
    }
    if (persist) this.persist(this.snapshotRows(new Set(previous.keys()), agents));
    return agents;
  }

  private snapshotRows(
    previousIds: ReadonlySet<string>,
    agents: ReadonlyMap<string, Agent>,
  ): DirectoryReplicaMutation[] {
    return [
      ...Array.from(previousIds)
        .filter((agentId) => !agents.has(agentId))
        .map((id): DirectoryReplicaMutation => ({ kind: "agent", type: "delete", id })),
      ...Array.from(agents.values(), (value) => this.agentUpsert(value)),
    ];
  }

  /**
   * Applies a changes-only read over `base`: the complete cached agents stored with the cursor it
   * resumed from, or by default the agents this session has read. Agents painted from the cache
   * since are outside the cursor's read, so they stay only if the read returns them.
   */
  commitChanges(
    entries: FetchAgentsEntry[],
    removals: readonly { id: string }[],
    deltas: readonly AgentDirectoryDelta[],
    base?: ReadonlyMap<string, Agent>,
  ): Map<string, Agent> {
    const merged = new Map<string, FetchAgentsEntry>();
    for (const agent of (base ?? this.confirmedSnapshot()).values()) {
      merged.set(agent.id, projectAgentDirectoryEntry(agent));
    }
    const previousIds = new Set(this.storeProjection.snapshot().keys());
    for (const entry of entries) merged.set(entry.agent.id, entry);
    const removalsAsDeltas: AgentDirectoryDelta[] = removals.map(({ id }) => ({
      kind: "remove",
      agentId: id,
    }));
    const agents = this.commitSnapshot(
      Array.from(merged.values()),
      [...removalsAsDeltas, ...deltas],
      false,
    );
    const touchedIds = new Set([
      ...[...previousIds].filter((id) => !agents.has(id)),
      ...entries.map((entry) => entry.agent.id),
      ...removals.map(({ id }) => id),
      ...deltas.map((delta) => (delta.kind === "remove" ? delta.agentId : delta.agent.id)),
    ]);
    this.persist(
      Array.from(touchedIds, (id): DirectoryReplicaMutation => {
        const value = agents.get(id);
        return value ? this.agentUpsert(value) : { kind: "agent", type: "delete", id };
      }),
    );
    return agents;
  }

  archive(agentId: string, archivedAt: string): void {
    this.advance(agentId);
    const archived = this.storeProjection.archive(agentId, archivedAt);
    if (archived) this.persist([this.agentUpsert(archived)]);
    clearArchiveAgentPending({ queryClient, serverId: this.serverId, agentId });
  }

  remove(agentId: string): void {
    this.members.delete(agentId);
    this.leanIds.delete(agentId);
    this.advance(agentId);
    this.storeProjection.remove(agentId);
    this.persist([{ kind: "agent", type: "delete", id: agentId }]);
  }

  applyTurnLiveness(
    agentId: string,
    transition: TurnLivenessTransition | readonly TurnLivenessTransition[],
  ): void {
    const wasRunning = this.storeProjection.get(agentId)?.turn.phase === "open";
    const accepted = this.storeProjection.applyTurn(agentId, transition);
    if (!accepted) return;
    this.persist([this.agentUpsert(accepted)]);
    if (wasRunning && accepted.turn.phase === "idle") this.onStoppedRunning(agentId);
  }

  private agentUpsert(agent: Agent): DirectoryReplicaMutation {
    return {
      kind: "agent",
      type: "upsert",
      id: agent.id,
      value: agent,
    };
  }

  /** A complete agent from the host replaced a lean cached one, unless the store kept it. */
  private confirm(accepted: Agent, updatedAt: string): void {
    if (accepted.updatedAt.getTime() === Date.parse(updatedAt)) this.leanIds.delete(accepted.id);
  }

  private advance(agentId: string): void {
    this.lifecycleVersions.set(agentId, (this.lifecycleVersions.get(agentId) ?? 0) + 1);
  }
}
