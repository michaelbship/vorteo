import { DatabaseSync } from "node:sqlite";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatFindModel } from "@/agent-stream/chat-find/model";
import { loadOlderAgentHistory } from "@/hooks/use-load-older-agent-history";
import { createInitDeferred, getInitDeferred, getInitKey } from "@/utils/agent-initialization";
import { ReplicaCache } from "@/runtime/replica-cache";
import {
  createSqliteReplicaRowStore,
  type ReplicaSqliteConnection,
  type SqliteValue,
} from "@/runtime/replica-cache/row-store-sqlite";
import { selectAgentTimelineState, useSessionStore, type Agent } from "@/stores/session-store";
import { processTimelineResponse } from "./session-stream-reducers";
import {
  createTimelineReplica,
  createViewedTimelineOwner,
  type TimelineResponsePayload,
} from "./viewed-timeline-sync";

const SERVER_ID = "switched-pagination-host";
const AGENT_ID = "00000000-0000-4000-8000-00000000db19";
const PASSIVE_EPOCH = "e-hash-2322-deterministic";

interface SyntheticRow {
  seq: number;
  seqStart: number;
  seqEnd: number;
  timestamp: string;
  item: AgentTimelineItem;
}

function buildMultiSwitchFixtureRows(): SyntheticRow[] {
  const rows: SyntheticRow[] = [];
  const baseMs = Date.parse("2026-12-08T18:00:13.209Z");
  const total = 2322;
  let userIndex = 0;

  for (let seq = 1; seq <= total; seq += 1) {
    const timestamp = new Date(baseMs + seq * 1000).toISOString();
    let item: AgentTimelineItem;
    if (seq === 2227) {
      item = {
        type: "profile_switch",
        switchId: "sw-1",
        reason: "manual",
        from: { provider: "codex", model: "gpt-5.4" },
        to: { provider: "claude", model: "sonnet" },
        carriedContextChars: 1200,
      };
    } else if (seq === 2322) {
      item = {
        type: "profile_switch",
        switchId: "sw-2",
        reason: "manual",
        from: { provider: "claude", model: "sonnet" },
        to: { provider: "claude", model: "haiku" },
        carriedContextChars: 1400,
      };
    } else if (seq % 23 === 1) {
      userIndex += 1;
      let needle = "";
      if (seq === 484) needle = " find-target-seg1";
      else if (seq === 2278) needle = " find-target-seg2";
      item = {
        type: "user_message",
        text: `Prompt #${userIndex} at seq ${seq}${needle}`,
        messageId: `u-${seq}`,
      };
    } else if (seq % 2 === 0) {
      item = {
        type: "tool_call",
        callId: `call-${seq}`,
        name: "read_file",
        status: "completed",
        detail: { type: "unknown", input: { seq }, output: `ok-${seq}` },
        error: null,
      };
    } else {
      item = {
        type: "assistant_message",
        text: `Assistant reply at seq ${seq}`,
      };
    }
    rows.push({ seq, seqStart: seq, seqEnd: seq, timestamp, item });
  }
  return rows;
}

/**
 * In-process server timeline projection simulator matching server `selectPage` semantics
 * (tail / before / after, epoch tracking, whole-turn boundary extension, staleCursor resets).
 */
class SimulatedTimelineServer {
  epoch: string;
  readonly rows: SyntheticRow[];

  constructor(rows: SyntheticRow[], epoch: string) {
    this.rows = rows;
    this.epoch = epoch;
  }

  private turnStart(index: number): number {
    let i = index;
    while (i > 0 && this.rows[i]!.item.type !== "user_message") {
      i -= 1;
    }
    return i;
  }

  fetch(request: {
    direction: "tail" | "before" | "after";
    cursor?: { epoch: string; seq: number };
    limit?: number;
    wholeTurns?: boolean;
    mergeWindow?: boolean;
  }): TimelineResponsePayload {
    const limit = request.limit ?? 40;
    const minSeq = this.rows.length > 0 ? this.rows[0]!.seq : 0;
    const maxSeq = this.rows.length > 0 ? this.rows[this.rows.length - 1]!.seq : 0;
    const staleCursor = request.cursor !== undefined && request.cursor.epoch !== this.epoch;
    const reset = staleCursor;
    const effectiveDirection = reset ? "tail" : request.direction;

    let slice: SyntheticRow[] = [];
    let hasOlder = false;
    let hasNewer = false;

    if (effectiveDirection === "tail") {
      const requested = Math.max(0, this.rows.length - limit);
      const start = request.wholeTurns ? this.turnStart(requested) : requested;
      slice = this.rows.slice(start);
      hasOlder = start > 0;
      hasNewer = false;
    } else if (effectiveDirection === "before") {
      const endSeq = Math.min(maxSeq, (request.cursor?.seq ?? maxSeq + 1) - 1);
      const endIdx = Math.max(0, Math.min(this.rows.length, endSeq));
      const requested = Math.max(0, endIdx - limit);
      const start = request.wholeTurns ? this.turnStart(requested) : requested;
      slice = this.rows.slice(start, endIdx);
      hasOlder = start > 0;
      hasNewer = endIdx < this.rows.length;
    } else {
      const startSeq = Math.max(minSeq, (request.cursor?.seq ?? 0) + 1);
      const startIdx = Math.max(0, startSeq - 1);
      const endIdx = Math.min(this.rows.length, startIdx + limit);
      slice = this.rows.slice(startIdx, endIdx);
      hasOlder = startIdx > 0;
      hasNewer = endIdx < this.rows.length;
    }

    const startCursor = slice.length > 0 ? { epoch: this.epoch, seq: slice[0]!.seqStart } : null;
    const endCursor =
      slice.length > 0 ? { epoch: this.epoch, seq: slice[slice.length - 1]!.seqEnd } : null;

    return {
      requestId: "req-sim",
      agentId: AGENT_ID,
      agent: null,
      direction: request.direction,
      projection: "projected",
      epoch: this.epoch,
      reset,
      staleCursor,
      gap: false,
      window: { minSeq, maxSeq, nextSeq: maxSeq + 1 },
      hasOlder,
      hasNewer,
      startCursor,
      endCursor,
      error: null,
      mergeWindow: request.mergeWindow,
      entries: slice.map((row) => ({
        provider: "claude",
        seqStart: row.seqStart,
        seqEnd: row.seqEnd,
        sourceSeqRanges: [{ startSeq: row.seqStart, endSeq: row.seqEnd }],
        collapsed: [],
        timestamp: row.timestamp,
        item: row.item,
      })),
    };
  }

  search(query: string) {
    const needle = query.toLowerCase();
    const locations: Array<{ seq: number; role: "user" | "assistant"; count: number }> = [];
    for (const row of this.rows) {
      if (row.item.type !== "user_message" && row.item.type !== "assistant_message") continue;
      if (row.item.text.toLowerCase().includes(needle)) {
        locations.push({
          seq: row.seq,
          role: row.item.type === "user_message" ? "user" : "assistant",
          count: 1,
        });
      }
    }
    return {
      agentId: AGENT_ID,
      requestId: "req-search",
      epoch: this.epoch,
      locations,
      nextCursor: null,
      error: null,
    };
  }
}

function createTestReplicaCache(): ReplicaCache {
  const db = new DatabaseSync(":memory:");
  const connection: ReplicaSqliteConnection = {
    async exec(sql) {
      db.exec(sql);
    },
    async run(sql, params = []) {
      db.prepare(sql).run(...params);
    },
    async all<Row>(sql: string, params: readonly SqliteValue[] = []) {
      return db.prepare(sql).all(...params) as Row[];
    },
    async transaction(operation) {
      db.exec("BEGIN IMMEDIATE");
      try {
        await operation(connection);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const storage = createSqliteReplicaRowStore({ open: async () => connection }, 1);
  return new ReplicaCache(storage, { clearLegacyCache: async () => {} });
}

function seedSessionAgent(status: "closed" | "idle" = "closed"): void {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null);
  const agent: Agent = {
    serverId: SERVER_ID,
    id: AGENT_ID,
    provider: "claude",
    status,
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date("2026-12-08T18:00:13.209Z"),
    updatedAt: new Date("2026-12-10T15:00:19.976Z"),
    lastUserMessageAt: new Date("2026-12-10T14:55:00.000Z"),
    lastActivityAt: new Date("2026-12-10T15:00:19.976Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
      supportsRewindConversation: false,
      supportsRewindFiles: false,
      supportsRewindBoth: false,
    },
    currentModeId: "bypassPermissions",
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    runtimeInfo: {
      provider: "claude",
      sessionId: null,
      model: "haiku",
      modeId: "bypassPermissions",
    },
    title: "Multi-Switch Coordinator",
    cwd: "/workspace/switched-history",
    workspaceId: "ws-switched-history",
    model: "haiku",
    parentAgentId: null,
    labels: {},
  };
  store.setAgents(SERVER_ID, new Map([[AGENT_ID, agent]]));
}

afterEach(() => {
  useSessionStore.getState().clearSession(SERVER_ID);
});

describe("App Suite B: switched history pagination, wake continuity, ChatFind & mergeWindow recovery", () => {
  it("1. ViewedTimelineOwner + useSessionStore + loadOlderAgentHistory paginates all 2,322 items to seq 1 with 0 drops or duplicates", async () => {
    seedSessionAgent("closed");
    const server = new SimulatedTimelineServer(buildMultiSwitchFixtureRows(), PASSIVE_EPOCH);
    const cache = createTestReplicaCache();
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: cache,
      prepareAgent: async () => undefined,
    });

    const owner = createViewedTimelineOwner({
      serverId: SERVER_ID,
      replica,
      replaceDemandedAgentIds: () => undefined,
      ports: {
        observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
        readCursor: (agentId) => {
          const state = selectAgentTimelineState(
            useSessionStore.getState().sessions[SERVER_ID],
            agentId,
          );
          return state.status === "synced" && state.range
            ? { epoch: state.range.epoch, endSeq: state.range.endSeq }
            : undefined;
        },
        fetchPage: async (agentId, plan) => {
          const store = useSessionStore.getState();
          const initKey = getInitKey(SERVER_ID, agentId);
          const shouldInit =
            selectAgentTimelineState(store.sessions[SERVER_ID], agentId).status !== "synced";
          if (shouldInit) {
            if (!getInitDeferred(initKey)) {
              const deferred = createInitDeferred(initKey, plan.direction ?? "tail");
              void deferred.promise.catch(() => undefined);
            }
            store.setInitializingAgents(SERVER_ID, (prev) => {
              const next = new Map(prev);
              next.set(agentId, true);
              return next;
            });
          }
          const payload = server.fetch({
            direction: plan.direction,
            cursor: plan.direction === "after" ? plan.cursor : undefined,
            limit: plan.limit,
            wholeTurns: true,
          });
          owner.applyTimelineResponse(payload);
          return { hasNewer: payload.hasNewer, endCursor: payload.endCursor };
        },
        fetchLatestTail: async () => {
          const payload = server.fetch({ direction: "tail", limit: 40, wholeTurns: true });
          owner.applyTimelineResponse(payload);
          return { hasNewer: payload.hasNewer, endCursor: payload.endCursor };
        },
        reportError: (err) => {
          throw new Error(
            `Unexpected timeline sync error: ${err instanceof Error ? err.message : String(err)}`,
          );
        },
      },
    });

    try {
      owner.replaceVisibleAgentIds("main", [AGENT_ID]);
      owner.setConnected(true);

      await vi.waitFor(() => {
        const timeline = selectAgentTimelineState(
          useSessionStore.getState().sessions[SERVER_ID],
          AGENT_ID,
        );
        expect(timeline.status).toBe("synced");
      });

      const initialState = useSessionStore.getState().sessions[SERVER_ID]!;
      let prevLength = initialState.agentStreamTail.get(AGENT_ID)?.length ?? 0;
      let prevStartSeq = initialState.agentTimelineCursor.get(AGENT_ID)?.startSeq ?? Infinity;
      expect(prevLength).toBeGreaterThanOrEqual(40);
      expect(initialState.agentTimelineCursor.get(AGENT_ID)?.epoch).toBe(PASSIVE_EPOCH);
      expect(initialState.agentTimelineHasOlder.get(AGENT_ID)).toBe(true);

      let inFlight = false;
      const client = {
        fetchAgentTimeline: async (
          _agentId: string,
          request: {
            direction: "before";
            cursor: { epoch: string; seq: number };
            limit: number;
            projection: "projected";
          },
        ) => {
          const payload = server.fetch({
            direction: request.direction,
            cursor: request.cursor,
            limit: request.limit,
            wholeTurns: true,
          });
          owner.applyTimelineResponse(payload);
          return payload;
        },
      };

      for (;;) {
        const currentSession = useSessionStore.getState().sessions[SERVER_ID];
        if (!currentSession?.agentTimelineHasOlder.get(AGENT_ID)) break;
        const cursor = currentSession.agentTimelineCursor.get(AGENT_ID);
        const loaded = await loadOlderAgentHistory(AGENT_ID, {
          client,
          cursor,
          hasOlder: true,
          isLoadingOlder: inFlight,
          setInFlight: (value) => {
            inFlight = value;
          },
        });
        expect(loaded).toBe(true);

        const session = useSessionStore.getState().sessions[SERVER_ID]!;
        const nextItems = session.agentStreamTail.get(AGENT_ID) ?? [];
        const nextCursor = session.agentTimelineCursor.get(AGENT_ID);
        expect(nextItems.length).toBeGreaterThan(prevLength);
        expect(nextCursor?.epoch).toBe(PASSIVE_EPOCH);
        expect(nextCursor!.startSeq).toBeLessThan(prevStartSeq);
        prevLength = nextItems.length;
        prevStartSeq = nextCursor!.startSeq;
      }

      const finalSession = useSessionStore.getState().sessions[SERVER_ID]!;
      const finalItems = finalSession.agentStreamTail.get(AGENT_ID) ?? [];
      expect(finalSession.agentTimelineCursor.get(AGENT_ID)?.startSeq).toBe(1);
      expect(finalItems).toHaveLength(2322);
      const seqs = finalItems.map((item) => item.timelineCursor?.seq);
      expect(new Set(seqs).size).toBe(2322);
      const switchIds = finalItems
        .filter((item) => item.kind === "profile_switch")
        .map((item) => (item.kind === "profile_switch" ? item.switchId : ""));
      expect(switchIds).toEqual(["sw-1", "sw-2"]);
    } finally {
      owner.dispose();
    }
  });

  it("2. status closed -> idle agent_update & passive->live wake mid-scroll preserves scrolled items with 0 resets", async () => {
    seedSessionAgent("closed");
    const server = new SimulatedTimelineServer(buildMultiSwitchFixtureRows(), PASSIVE_EPOCH);
    const cache = createTestReplicaCache();
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: cache,
      prepareAgent: async () => undefined,
    });
    const owner = createViewedTimelineOwner({
      serverId: SERVER_ID,
      replica,
      replaceDemandedAgentIds: () => undefined,
      ports: {
        observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
        readCursor: () => undefined,
        fetchPage: async (agentId, plan) => {
          const store = useSessionStore.getState();
          const initKey = getInitKey(SERVER_ID, agentId);
          const shouldInit =
            selectAgentTimelineState(store.sessions[SERVER_ID], agentId).status !== "synced";
          if (shouldInit) {
            if (!getInitDeferred(initKey)) {
              const deferred = createInitDeferred(initKey, plan.direction ?? "tail");
              void deferred.promise.catch(() => undefined);
            }
            store.setInitializingAgents(SERVER_ID, (prev) => {
              const next = new Map(prev);
              next.set(agentId, true);
              return next;
            });
          }
          const payload = server.fetch({
            direction: plan.direction,
            cursor: plan.direction === "after" ? plan.cursor : undefined,
            limit: plan.limit,
            wholeTurns: true,
          });
          owner.applyTimelineResponse(payload);
          return { hasNewer: payload.hasNewer, endCursor: payload.endCursor };
        },
        fetchLatestTail: async () => {
          const payload = server.fetch({ direction: "tail", limit: 40, wholeTurns: true });
          owner.applyTimelineResponse(payload);
          return { hasNewer: payload.hasNewer, endCursor: payload.endCursor };
        },
        reportError: () => undefined,
      },
    });

    try {
      owner.replaceVisibleAgentIds("main", [AGENT_ID]);
      owner.setConnected(true);
      await vi.waitFor(() => {
        expect(
          selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID).status,
        ).toBe("synced");
      });

      const fetchOlderPage = async () => {
        const session = useSessionStore.getState().sessions[SERVER_ID]!;
        const cursor = session.agentTimelineCursor.get(AGENT_ID)!;
        const payload = server.fetch({
          direction: "before",
          cursor: { epoch: cursor.epoch, seq: cursor.startSeq },
          limit: 40,
          wholeTurns: true,
        });
        expect(payload.reset).toBe(false);
        owner.applyTimelineResponse(payload);
      };

      // Scroll up 5 pages passively.
      for (let i = 0; i < 5; i += 1) await fetchOlderPage();
      const countBeforeWake = useSessionStore
        .getState()
        .sessions[SERVER_ID]!.agentStreamTail.get(AGENT_ID)!.length;
      const startBeforeWake = useSessionStore
        .getState()
        .sessions[SERVER_ID]!.agentTimelineCursor.get(AGENT_ID)!.startSeq;

      // Simulate agent_update transitioning status "closed" -> "idle" on wake (with E_live === E_hash).
      const existing = useSessionStore.getState().sessions[SERVER_ID]!.agents.get(AGENT_ID)!;
      useSessionStore.getState().setAgents(
        SERVER_ID,
        new Map([
          [
            AGENT_ID,
            {
              ...existing,
              status: "idle",
              updatedAt: new Date("2026-12-15T01:00:00.000Z"),
            },
          ],
        ]),
      );

      // Timeline items & cursor stay completely untouched by agent_update.
      expect(
        useSessionStore.getState().sessions[SERVER_ID]!.agentStreamTail.get(AGENT_ID)!.length,
      ).toBe(countBeforeWake);
      expect(
        useSessionStore.getState().sessions[SERVER_ID]!.agentTimelineCursor.get(AGENT_ID)!.startSeq,
      ).toBe(startBeforeWake);

      // Continue scrolling 5 more pages post-wake -> 0 resets, 0 item loss.
      for (let i = 0; i < 5; i += 1) await fetchOlderPage();
      const countAfterWake = useSessionStore
        .getState()
        .sessions[SERVER_ID]!.agentStreamTail.get(AGENT_ID)!.length;
      const startAfterWake = useSessionStore
        .getState()
        .sessions[SERVER_ID]!.agentTimelineCursor.get(AGENT_ID)!.startSeq;
      expect(countAfterWake).toBeGreaterThan(countBeforeWake);
      expect(startAfterWake).toBeLessThan(startBeforeWake);
      expect(
        useSessionStore.getState().sessions[SERVER_ID]!.agentTimelineHasOlder.get(AGENT_ID),
      ).toBe(true);
    } finally {
      owner.dispose();
    }
  });

  it("3a. ChatFindModel searches unloaded thread on passive epoch and jumps to older seq 484 without waking", async () => {
    seedSessionAgent("closed");
    const server = new SimulatedTimelineServer(buildMultiSwitchFixtureRows(), PASSIVE_EPOCH);
    const tailPayload = server.fetch({ direction: "tail", limit: 40, wholeTurns: true });
    const initialReduced = processTimelineResponse({
      payload: tailPayload,
      currentTail: [],
      currentHead: [],
      currentCursor: undefined,
      isInitializing: false,
      hasActiveInitDeferred: false,
      initRequestDirection: "tail",
      sendingClientMessageIds: [],
    });

    let currentTail = initialReduced.tail;
    let currentCursor = initialReduced.cursor ?? undefined;
    const revealed: string[] = [];

    const model = new ChatFindModel({
      search: async (query) => server.search(query),
      load: async (epoch, seq) => {
        const jumpPayload = server.fetch({
          direction: "before",
          cursor: { epoch, seq: seq + 1 },
          limit: 40,
          wholeTurns: true,
          mergeWindow: true,
        });
        const merged = processTimelineResponse({
          payload: jumpPayload,
          currentTail,
          currentHead: [],
          currentCursor,
          isInitializing: false,
          hasActiveInitDeferred: false,
          initRequestDirection: "tail",
          sendingClientMessageIds: [],
        });
        currentTail = merged.tail;
        currentCursor = merged.cursor ?? undefined;
        model.updateHistory(PASSIVE_EPOCH, currentTail);
      },
      reveal: async (id) => {
        revealed.push(id);
        return { count: 1, occurrence: 0 };
      },
      clear: () => undefined,
    });

    try {
      model.updateHistory(PASSIVE_EPOCH, currentTail);
      model.open();
      model.setQuery("find-target");
      await vi.waitFor(() => expect(model.getSnapshot().phase).toBe("ready"));
      expect(model.getSnapshot().failure).toBeNull();
      expect(model.getSnapshot().count).toBe(2);
      expect(revealed.length).toBeGreaterThan(0);
      expect(currentTail.some((item) => item.timelineCursor?.seq === 484)).toBe(true);
    } finally {
      model.close();
    }
  });

  it("3b. Bug B3 client: processTimelineResponse with mergeWindow: true + reset: true adopts new epoch instead of silently dropping and wedging", () => {
    const serverV1 = new SimulatedTimelineServer(buildMultiSwitchFixtureRows(), "epoch-1");
    const initialPayload = serverV1.fetch({ direction: "tail", limit: 40, wholeTurns: true });
    const initial = processTimelineResponse({
      payload: initialPayload,
      currentTail: [],
      currentHead: [],
      currentCursor: undefined,
      isInitializing: false,
      hasActiveInitDeferred: false,
      initRequestDirection: "tail",
      sendingClientMessageIds: [],
    });
    expect(initial.cursor?.epoch).toBe("epoch-1");

    // Server moved to epoch-2 (e.g. force rehydration) and responds to an outline/jump mergeWindow
    // request with reset: true, staleCursor: true, epoch: "epoch-2", and the fresh tail window.
    const serverV2 = new SimulatedTimelineServer(buildMultiSwitchFixtureRows(), "epoch-2");
    const resetJumpPayload = serverV2.fetch({
      direction: "before",
      cursor: { epoch: "epoch-1", seq: 500 },
      limit: 40,
      wholeTurns: true,
      mergeWindow: true,
    });
    expect(resetJumpPayload.reset).toBe(true);
    expect(resetJumpPayload.staleCursor).toBe(true);
    expect(resetJumpPayload.mergeWindow).toBe(true);
    expect(resetJumpPayload.epoch).toBe("epoch-2");

    const recovered = processTimelineResponse({
      payload: resetJumpPayload,
      currentTail: initial.tail,
      currentHead: [],
      currentCursor: initial.cursor ?? undefined,
      isInitializing: false,
      hasActiveInitDeferred: false,
      initRequestDirection: "tail",
      sendingClientMessageIds: [],
    });

    // Must adopt epoch-2 and populate items instead of staying wedged on epoch-1!
    expect(recovered.cursor?.epoch).toBe("epoch-2");
    expect(recovered.cursorChanged).toBe(true);
    expect(recovered.tail.length).toBeGreaterThan(0);
    expect(recovered.tail.every((item) => item.timelineCursor?.epoch === "epoch-2")).toBe(true);
  });

  it("4. replica-cache warm reopen -> catch-up -> scroll-up keeps items non-empty on every frame", async () => {
    seedSessionAgent("closed");
    const server = new SimulatedTimelineServer(buildMultiSwitchFixtureRows(), PASSIVE_EPOCH);
    const cache = createTestReplicaCache();

    // First session opens and commits tail to replica-cache.
    const replica1 = createTimelineReplica({
      serverId: SERVER_ID,
      storage: cache,
      prepareAgent: async () => undefined,
    });
    const owner1 = createViewedTimelineOwner({
      serverId: SERVER_ID,
      replica: replica1,
      replaceDemandedAgentIds: () => undefined,
      ports: {
        observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
        readCursor: () => undefined,
        fetchPage: async (_agentId, plan) => {
          const payload = server.fetch({
            direction: plan.direction,
            cursor: plan.direction === "after" ? plan.cursor : undefined,
            limit: plan.limit,
            wholeTurns: true,
          });
          owner1.applyTimelineResponse(payload);
          return { hasNewer: payload.hasNewer, endCursor: payload.endCursor };
        },
        fetchLatestTail: async () => {
          const payload = server.fetch({ direction: "tail", limit: 40, wholeTurns: true });
          owner1.applyTimelineResponse(payload);
          return { hasNewer: payload.hasNewer, endCursor: payload.endCursor };
        },
        reportError: () => undefined,
      },
    });
    owner1.replaceVisibleAgentIds("main", [AGENT_ID]);
    owner1.setConnected(true);
    await vi.waitFor(() => {
      expect(
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID).status,
      ).toBe("synced");
    });
    await cache.flush();
    owner1.dispose();

    // Fresh reopen (clear in-memory Zustand state, keep SQLite replica-cache).
    useSessionStore.getState().clearSession(SERVER_ID);
    seedSessionAgent("closed");
    const observedLengths: number[] = [];
    const unsubscribe = useSessionStore.subscribe((state) => {
      const items = state.sessions[SERVER_ID]?.agentStreamTail.get(AGENT_ID);
      if (items !== undefined) observedLengths.push(items.length);
    });

    const replica2 = createTimelineReplica({
      serverId: SERVER_ID,
      storage: cache,
      prepareAgent: async () => undefined,
    });
    const owner2 = createViewedTimelineOwner({
      serverId: SERVER_ID,
      replica: replica2,
      replaceDemandedAgentIds: () => undefined,
      ports: {
        observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
        readCursor: (agentId) => {
          const state = selectAgentTimelineState(
            useSessionStore.getState().sessions[SERVER_ID],
            agentId,
          );
          return state.status === "synced" && state.range
            ? { epoch: state.range.epoch, endSeq: state.range.endSeq }
            : undefined;
        },
        fetchPage: async (_agentId, plan) => {
          const payload = server.fetch({
            direction: plan.direction,
            cursor: plan.direction === "after" ? plan.cursor : undefined,
            limit: plan.limit,
            wholeTurns: true,
          });
          owner2.applyTimelineResponse(payload);
          return { hasNewer: payload.hasNewer, endCursor: payload.endCursor };
        },
        fetchLatestTail: async () => {
          const payload = server.fetch({ direction: "tail", limit: 40, wholeTurns: true });
          owner2.applyTimelineResponse(payload);
          return { hasNewer: payload.hasNewer, endCursor: payload.endCursor };
        },
        reportError: () => undefined,
      },
    });

    try {
      owner2.replaceVisibleAgentIds("main", [AGENT_ID]);
      owner2.setConnected(true);
      await vi.waitFor(() => {
        expect(
          selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID).status,
        ).toBe("synced");
      });

      // Scroll up 3 pages after warm catch-up.
      for (let i = 0; i < 3; i += 1) {
        const cursor = useSessionStore
          .getState()
          .sessions[SERVER_ID]!.agentTimelineCursor.get(AGENT_ID)!;
        const payload = server.fetch({
          direction: "before",
          cursor: { epoch: cursor.epoch, seq: cursor.startSeq },
          limit: 40,
          wholeTurns: true,
        });
        owner2.applyTimelineResponse(payload);
      }

      // Never flashed blank (0 items) at any frame!
      expect(observedLengths.length).toBeGreaterThan(0);
      expect(observedLengths.every((len) => len > 0)).toBe(true);
      expect(
        useSessionStore.getState().sessions[SERVER_ID]!.agentTimelineCursor.get(AGENT_ID)!.startSeq,
      ).toBeLessThan(2200);
    } finally {
      unsubscribe();
      owner2.dispose();
    }
  });
});
