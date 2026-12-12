import { DatabaseSync } from "node:sqlite";
import { ReplicaCache } from "@/runtime/replica-cache";
import {
  createSqliteReplicaRowStore,
  type ReplicaSqliteConnection,
  type SqliteValue,
} from "@/runtime/replica-cache/row-store-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import type { CachedTimeline } from "@/runtime/replica-cache";
import { selectAgentTimelineState, useSessionStore } from "@/stores/session-store";
import { useCreateFlowStore, type PendingCreateAttempt } from "@/stores/create-flow-store";
import type { StreamItem, UserMessageItem } from "@/types/stream";
import type { QueuePresentation } from "@getpaseo/protocol/message-queue";
import {
  createTimelineReplica,
  createViewedTimelineOwner,
  type TimelineReplicaStorage,
  type TimelineResponsePayload,
  type ViewedTimelineOwner,
  type ViewedTimelineOwnerPorts,
} from "./viewed-timeline-sync";
import { planTimelineCatchUpAfter, planTimelineTailFetch } from "./timeline-sync-plan";

const SERVER_ID = "timeline-replica-host";
const AGENT_ID = "agent-1";

function item(id: string, text: string, seq: number): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text,
    timestamp: new Date("2026-08-26T10:00:00.000Z"),
    timelineCursor: { epoch: "epoch-1", seq },
  };
}

function cachedTimeline(): CachedTimeline {
  return {
    agentId: AGENT_ID,
    items: [item("cached", "cached", 4)],
    range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
    hasOlder: true,
  };
}

function createOwner(storage: TimelineReplicaStorage): ViewedTimelineOwner {
  const replica = createTimelineReplica({
    serverId: SERVER_ID,
    storage,
    prepareAgent: async () => undefined,
  });
  return createViewedTimelineOwner({
    serverId: SERVER_ID,
    replica,
    replaceDemandedAgentIds: () => undefined,
    ports: {
      observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
      readCursor: () => undefined,
      fetchPage: async () => ({ hasNewer: false, endCursor: null }),
      fetchLatestTail: async () => ({ hasNewer: false, endCursor: null }),
      reportError: () => undefined,
    },
  });
}

function applySynced(agentId: string, seq: number): void {
  useSessionStore.getState().applyAgentTimelineResponseState(SERVER_ID, agentId, {
    items: [item(`network-${agentId}`, "network", seq)],
    head: [],
    range: { epoch: "epoch-1", startSeq: 1, endSeq: seq },
    older: "available",
    newer: false,
    synchronized: true,
    acknowledgedClientMessageIds: [],
  });
}

afterEach(() => useSessionStore.getState().clearSession(SERVER_ID));

describe("viewed timeline persistence", () => {
  it("keeps one complete reply when live chunks arrive before a cached chat catches up", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const partial = "Paragraph 1. Paragraph 2.";
    const complete = `${partial} Paragraph 3. END`;
    const owner = createOwner({
      readTimeline: async () => ({
        agentId: AGENT_ID,
        items: [{ ...item("reply-1", partial, 4), messageId: "reply-1" }],
        range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
        hasOlder: false,
      }),
      commitTimeline: () => undefined,
    });
    try {
      owner.replaceVisibleAgentIds("test", [AGENT_ID]);
      await expect
        .poll(
          () =>
            selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID)
              .status,
        )
        .toBe("painted");
      owner.enqueueStreamEvent(AGENT_ID, {
        event: {
          type: "timeline",
          provider: "codex",
          item: { type: "assistant_message", text: " Paragraph 3.", messageId: "reply-1" },
        } as AgentStreamEventPayload,
        seq: 5,
        epoch: "epoch-1",
        timestamp: new Date("2026-08-26T10:00:01.000Z"),
      });
      owner.flushStreamAgent(AGENT_ID);
      owner.applyTimelineResponse({
        requestId: "resume",
        agentId: AGENT_ID,
        agent: null,
        direction: "after",
        projection: "projected",
        reset: false,
        epoch: "epoch-1",
        window: { minSeq: 1, maxSeq: 6, nextSeq: 7 },
        startCursor: { epoch: "epoch-1", seq: 5 },
        endCursor: { epoch: "epoch-1", seq: 6 },
        entries: [
          {
            provider: "codex",
            item: { type: "assistant_message", text: complete, messageId: "reply-1" },
            timestamp: "2026-08-26T10:00:02.000Z",
            seqStart: 2,
            seqEnd: 6,
            sourceSeqRanges: [{ startSeq: 2, endSeq: 6 }],
            collapsed: ["assistant_merge"],
          },
        ],
        error: null,
        hasNewer: false,
        hasOlder: false,
        staleCursor: false,
        gap: false,
      });
      const replyTexts = () => {
        const session = useSessionStore.getState().sessions[SERVER_ID];
        return [
          ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
          ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
        ]
          .filter((entry) => entry.kind === "assistant_message")
          .map((entry) => entry.text);
      };
      expect.soft(replyTexts()).toEqual([complete]);
      owner.enqueueStreamEvent(AGENT_ID, {
        event: { type: "turn_completed", provider: "codex" } as AgentStreamEventPayload,
        seq: 7,
        epoch: "epoch-1",
        timestamp: new Date("2026-08-26T10:00:03.000Z"),
      });
      owner.flushStreamAgent(AGENT_ID);
      expect.soft(replyTexts()).toEqual([complete]);
    } finally {
      owner.dispose();
    }
  });

  it("shares an in-flight cache preparation with the viewed owner", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    let reads = 0;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: () => {
          reads += 1;
          return read;
        },
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });

    const routePreparation = replica.prepare(AGENT_ID);
    const ownerPreparation = replica.prepare(AGENT_ID);
    release(cachedTimeline());
    await Promise.all([routePreparation, ownerPreparation]);

    expect(reads).toBe(1);
    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 4 });
  });

  it("paints cached history without claiming authoritative synchronization", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const owner = createOwner({
      readTimeline: async () => cachedTimeline(),
      commitTimeline: () => undefined,
    });

    owner.replaceVisibleAgentIds("test", [AGENT_ID]);

    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toEqual({ status: "painted", items: cachedTimeline().items });
    owner.dispose();
  });

  it("reconciles an overlapping projected message against its cached cursor", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const partial = "```mermaid\nflowchart LR\n  Start --> Mid";
    const complete = `${partial}dle\n  Middle --> Done\n\`\`\``;
    const owner = createOwner({
      readTimeline: async () => ({
        agentId: AGENT_ID,
        items: [item("cached", partial, 4)],
        range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
        hasOlder: false,
      }),
      commitTimeline: () => undefined,
    });

    owner.replaceVisibleAgentIds("test", [AGENT_ID]);
    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toMatchObject({ status: "painted" });

    owner.applyTimelineResponse({
      requestId: "page-after-cache",
      agentId: AGENT_ID,
      agent: null,
      direction: "after",
      projection: "projected",
      reset: false,
      epoch: "epoch-1",
      window: { minSeq: 1, maxSeq: 5, nextSeq: 6 },
      startCursor: { epoch: "epoch-1", seq: 5 },
      endCursor: { epoch: "epoch-1", seq: 5 },
      entries: [
        {
          provider: "mock",
          item: { type: "assistant_message", text: complete },
          timestamp: "2026-08-26T10:00:00.000Z",
          seqStart: 2,
          seqEnd: 5,
          sourceSeqRanges: [{ startSeq: 2, endSeq: 5 }],
          collapsed: ["assistant_merge"],
        },
      ],
      error: null,
      hasNewer: false,
      hasOlder: false,
      staleCursor: false,
      gap: false,
    });

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect([
      ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
      ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
    ]).toMatchObject([{ kind: "assistant_message", text: complete }]);
    owner.dispose();
  });

  it("reopens painted live mutations without persisting authoritative coverage", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let durable: CachedTimeline | undefined = cachedTimeline();
    let pending: CachedTimeline | undefined;
    const storage: TimelineReplicaStorage = {
      readTimeline: async () => durable,
      commitTimeline: (_serverId, _agentId, timeline) => {
        pending = timeline;
      },
    };
    const first = createOwner(storage);
    first.replaceVisibleAgentIds("test", [AGENT_ID]);
    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toMatchObject({ status: "painted" });

    first.enqueueStreamEvent(AGENT_ID, {
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "assistant_message", text: "live", messageId: "live" },
      } as AgentStreamEventPayload,
      seq: 5,
      epoch: "epoch-1",
      timestamp: new Date("2026-08-26T10:00:01.000Z"),
    });
    first.flushStreamAgent(AGENT_ID);

    expect(pending).toMatchObject({ range: null, hasOlder: false });
    expect(pending?.items.map((entry) => entry.id)).toEqual(["cached", expect.any(String)]);
    durable = pending;
    first.dispose();
    useSessionStore.getState().clearSession(SERVER_ID);
    useSessionStore.getState().initializeSession(SERVER_ID, null);

    const reopened = createOwner(storage);
    reopened.replaceVisibleAgentIds("test", [AGENT_ID]);
    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toMatchObject({
        status: "painted",
        items: [
          expect.objectContaining({ id: "cached" }),
          expect.objectContaining({ text: "live" }),
        ],
      });
    reopened.dispose();
  });

  it("does not let a late cache read overwrite newer network state", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const owner = createOwner({
      readTimeline: () => read,
      commitTimeline: () => undefined,
    });

    owner.replaceVisibleAgentIds("test", [AGENT_ID]);
    applySynced(AGENT_ID, 8);
    release(cachedTimeline());

    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toMatchObject({ status: "synced", range: { endSeq: 8 } });
    owner.dispose();
  });

  it("paints cached rows without replacing a live head that arrives during preparation", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: () => read,
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });

    const preparation = replica.prepare(AGENT_ID);
    useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
      head: [item("live", "live", 5)],
    });
    release(cachedTimeline());
    await preparation;

    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 4 });
    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
    ).toEqual({ status: "painted", items: cachedTimeline().items });
    expect(useSessionStore.getState().sessions[SERVER_ID]?.agentStreamHead.get(AGENT_ID)).toEqual([
      item("live", "live", 5),
    ]);
  });

  it("preparing an already painted cache again keeps history out of the live head", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: { readTimeline: async () => cachedTimeline(), commitTimeline: () => undefined },
      prepareAgent: async () => undefined,
    });
    await replica.prepare(AGENT_ID);
    const painted = useSessionStore.getState().sessions[SERVER_ID]!.agentStreamTail.get(AGENT_ID);
    expect(painted).toEqual(cachedTimeline().items);
    await replica.prepare(AGENT_ID);
    const session = useSessionStore.getState().sessions[SERVER_ID]!;
    expect(session.agentStreamHead.get(AGENT_ID) ?? []).toEqual([]);
    expect(session.agentStreamTail.get(AGENT_ID)).toBe(painted);
  });

  it("reconciles a live head that overlaps the cached canonical timeline", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: () => read,
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });

    const preparation = replica.prepare(AGENT_ID);
    useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
      head: [item("cached", "cached", 4), item("live", "live", 5)],
    });
    release(cachedTimeline());
    await preparation;

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect([
      ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
      ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
    ]).toEqual([item("cached", "cached", 4), item("live", "live", 5)]);
    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 4 });
  });

  it("reconciles cached rows with a non-authoritative timeline painted during preparation", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: () => read,
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });

    const preparation = replica.prepare(AGENT_ID);
    useSessionStore.getState().applyAgentTimelineResponseState(SERVER_ID, AGENT_ID, {
      items: [item("live", "live", 5)],
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: false,
      acknowledgedClientMessageIds: [],
    });
    release(cachedTimeline());
    await preparation;

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect([
      ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
      ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
    ]).toEqual([item("cached", "cached", 4), item("live", "live", 5)]);
    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 4 });
  });

  it("persists accepted live stream commits through the owner", () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    applySynced(AGENT_ID, 8);
    const commits: CachedTimeline[] = [];
    const owner = createOwner({
      readTimeline: async () => undefined,
      commitTimeline: (_serverId, _agentId, timeline) => commits.push(timeline),
    });
    owner.enqueueStreamEvent(AGENT_ID, {
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "assistant_message", text: "live", messageId: "live" },
      } as AgentStreamEventPayload,
      seq: 9,
      epoch: "epoch-1",
      timestamp: new Date("2026-08-26T10:00:01.000Z"),
    });
    owner.flushStreamAgent(AGENT_ID);

    expect(commits.at(-1)?.items.at(-1)).toMatchObject({ text: "live" });
    expect(commits.at(-1)?.range?.endSeq).toBe(9);
    owner.dispose();
  });

  it("applies and persists authoritative pages inside the owner", () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const keys: string[] = [];
    const owner = createOwner({
      readTimeline: async () => undefined,
      commitTimeline: (_serverId, agentId) => keys.push(agentId),
    });

    owner.applyTimelineResponse({
      requestId: "page-1",
      agentId: AGENT_ID,
      agent: null,
      direction: "tail",
      projection: "projected",
      reset: false,
      epoch: "epoch-1",
      window: { minSeq: 1, maxSeq: 0, nextSeq: 1 },
      startCursor: null,
      endCursor: null,
      entries: [],
      error: null,
      hasNewer: false,
      hasOlder: false,
      staleCursor: false,
      gap: false,
    });

    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
    ).toMatchObject({ status: "synced" });
    expect(keys).toEqual([AGENT_ID]);
    owner.dispose();
  });

  it("persists demanded agents independently", () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const keys: string[] = [];
    const owner = createOwner({
      readTimeline: async () => undefined,
      commitTimeline: (_serverId, agentId) => keys.push(agentId),
    });

    applySynced(AGENT_ID, 8);
    applySynced("agent-2", 3);
    for (const [agentId, seq] of [
      [AGENT_ID, 9],
      ["agent-2", 4],
    ] as const) {
      owner.enqueueStreamEvent(agentId, {
        event: {
          type: "timeline",
          provider: "codex",
          item: { type: "assistant_message", text: agentId, messageId: `live-${agentId}` },
        } as AgentStreamEventPayload,
        seq,
        epoch: "epoch-1",
        timestamp: new Date("2026-08-26T10:00:01.000Z"),
      });
      owner.flushStreamAgent(agentId);
    }

    expect(keys).toEqual([AGENT_ID, "agent-2"]);
    owner.dispose();
  });
});

describe("create handoff lifetime", () => {
  const DRAFT_ID = "draft-1";

  afterEach(() => useCreateFlowStore.getState().clearAll());

  function sentCreateHandoff(): void {
    useCreateFlowStore.getState().setPending({
      draftId: DRAFT_ID,
      serverId: SERVER_ID,
      agentId: AGENT_ID,
      clientMessageId: "client-message-1",
      text: "Create this chat.",
      timestamp: 0,
    });
    useCreateFlowStore.getState().markLifecycle({ draftId: DRAFT_ID, lifecycle: "sent" });
  }

  function createHandoff(): PendingCreateAttempt | undefined {
    return useCreateFlowStore.getState().pendingByDraftId[DRAFT_ID];
  }

  function syncedTailPage(): Parameters<ViewedTimelineOwner["applyTimelineResponse"]>[0] {
    return {
      requestId: "tail-1",
      agentId: AGENT_ID,
      agent: null,
      direction: "tail",
      projection: "projected",
      reset: false,
      epoch: "epoch-1",
      window: { minSeq: 1, maxSeq: 0, nextSeq: 1 },
      startCursor: null,
      endCursor: null,
      entries: [],
      error: null,
      hasNewer: false,
      hasOlder: false,
      staleCursor: false,
      gap: false,
    };
  }

  interface HeldCatchUpOwner {
    owner: ViewedTimelineOwner;
    release: () => void;
  }

  async function ownerWithHeldCatchUp(): Promise<HeldCatchUpOwner> {
    let releaseTailFetch!: () => void;
    let tailFetchStarted = false;
    const tailFetched = new Promise<void>((resolve) => {
      releaseTailFetch = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: { readTimeline: async () => undefined, commitTimeline: () => undefined },
      prepareAgent: async () => undefined,
    });
    const owner = createViewedTimelineOwner({
      serverId: SERVER_ID,
      replica,
      replaceDemandedAgentIds: () => undefined,
      ports: {
        observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
        readCursor: () => undefined,
        fetchPage: async () => {
          tailFetchStarted = true;
          await tailFetched;
          return { hasNewer: false, endCursor: null };
        },
        fetchLatestTail: async () => ({ hasNewer: false, endCursor: null }),
        reportError: () => undefined,
      },
    });

    owner.setConnected(true);
    owner.replaceVisibleAgentIds("test", [AGENT_ID]);
    await expect.poll(() => tailFetchStarted).toBe(true);
    return { owner, release: releaseTailFetch };
  }

  it("keeps the handoff through the first synchronized page and releases it when the chat is current", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    sentCreateHandoff();
    const { owner, release } = await ownerWithHeldCatchUp();

    owner.applyTimelineResponse(syncedTailPage());
    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
    ).toMatchObject({ status: "synced" });
    expect(createHandoff()).toMatchObject({ agentId: AGENT_ID, lifecycle: "sent" });

    release();
    await expect.poll(() => createHandoff()).toBeUndefined();
    owner.dispose();
  });

  it("releases the handoff when the chat's tab closes before catch-up completes", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    sentCreateHandoff();
    const { owner, release } = await ownerWithHeldCatchUp();

    owner.replaceVisibleAgentIds("test", []);
    owner.replaceOpenTabAgentIds([]);

    expect(createHandoff()).toBeUndefined();
    release();
    owner.dispose();
  });
});

function createSqliteCache() {
  const database = new DatabaseSync(":memory:");
  let beforeRead = async () => {};
  const connection: ReplicaSqliteConnection = {
    async exec(sql) {
      database.exec(sql);
    },
    async run(sql, params = []) {
      database.prepare(sql).run(...params);
    },
    async all<Row>(sql: string, params: readonly SqliteValue[] = []) {
      const rows = database.prepare(sql).all(...params) as Row[];
      if (sql.includes("FROM rows") && sql.includes("WHERE")) await beforeRead();
      return rows;
    },
    async transaction(operation) {
      database.exec("BEGIN IMMEDIATE");
      try {
        await operation(connection);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const storage = createSqliteReplicaRowStore({ open: async () => connection }, 1);
  const cache = new ReplicaCache(storage, { clearLegacyCache: async () => {} });
  return {
    cache,
    database,
    holdRead: (operation: () => Promise<void>) => {
      beforeRead = operation;
    },
  };
}

describe("SQLite baseline restoration", () => {
  it.each([false, true])(
    "keeps display-only cached history under a live event (synced=%s)",
    async (synced) => {
      useSessionStore.getState().initializeSession(SERVER_ID, null);
      const { cache, database, holdRead } = createSqliteCache();
      cache.setHosts([SERVER_ID]);
      cache.commitTimeline(SERVER_ID, AGENT_ID, {
        ...cachedTimeline(),
        items: [item("earlier", "earlier", 1), ...cachedTimeline().items],
        range: null,
      });
      await cache.flush();
      holdRead(async () => {
        if (synced) applySynced(AGENT_ID, 8);
        else
          useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
            head: [item("cached", "cached", 4), item("live", "live", 5)],
          });
      });
      const replica = createTimelineReplica({
        serverId: SERVER_ID,
        storage: cache,
        prepareAgent: async () => {},
      });
      await replica.prepare(AGENT_ID);
      const session = useSessionStore.getState().sessions[SERVER_ID];
      const timeline = selectAgentTimelineState(session, AGENT_ID);
      expect(timeline.status).toBe(synced ? "synced" : "painted");
      expect([
        ...(timeline.status === "cold" ? [] : timeline.items),
        ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
      ]).toEqual(
        synced
          ? [item(`network-${AGENT_ID}`, "network", 8)]
          : [item("earlier", "earlier", 1), item("cached", "cached", 4), item("live", "live", 5)],
      );
      expect(replica.readCursor(AGENT_ID)).toBeUndefined();
      database.close();
    },
  );

  it("starts the timeline disk read while agent preparation is pending", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const { cache, database, holdRead } = createSqliteCache();
    cache.setHosts([SERVER_ID]);
    cache.commitTimeline(SERVER_ID, AGENT_ID, cachedTimeline());
    await cache.flush();
    let readStarted = false;
    let release!: () => void;
    const agentReady = new Promise<void>((resolve) => {
      release = resolve;
    });
    holdRead(async () => {
      readStarted = true;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: cache,
      prepareAgent: () => agentReady,
    });
    const preparation = replica.prepare(AGENT_ID);
    try {
      await expect.poll(() => readStarted, { timeout: 500 }).toBe(true);
    } finally {
      release();
      await preparation;
      database.close();
    }
  });
});

describe("timeline retention", () => {
  interface DaemonEvent {
    seq: number;
    type: "user_message" | "assistant_message";
    text: string;
    messageId: string;
  }

  type ForwardRequest = Parameters<ViewedTimelineOwnerPorts["fetchPage"]>[1];

  /** A daemon that projects each message's chunks into one row, as projected fetches do. */
  function createDaemon() {
    const events = new Map<string, DaemonEvent[]>();
    let subscribed: string[] = [];
    let owner: ViewedTimelineOwner | null = null;

    function page(agentId: string, request: ForwardRequest): TimelineResponsePayload {
      const log = events.get(agentId) ?? [];
      const after = request.direction === "after" ? request.cursor.seq : 0;
      const rows: TimelineResponsePayload["entries"] = [];
      for (const event of log) {
        const last = rows.at(-1);
        if (last && "messageId" in last.item && last.item.messageId === event.messageId) {
          last.item = { ...last.item, text: last.item.text + event.text };
          last.seqEnd = event.seq;
          last.sourceSeqRanges = [{ startSeq: last.seqStart, endSeq: event.seq }];
          last.collapsed = ["assistant_merge"];
          continue;
        }
        rows.push({
          provider: "codex",
          item: { type: event.type, text: event.text, messageId: event.messageId },
          timestamp: "2026-12-11T10:00:00.000Z",
          seqStart: event.seq,
          seqEnd: event.seq,
          sourceSeqRanges: [{ startSeq: event.seq, endSeq: event.seq }],
          collapsed: [],
        });
      }
      const entries = rows.filter((row) => row.seqEnd > after);
      const lastSeq = log.at(-1)?.seq ?? 0;
      return {
        requestId: `${request.direction}-${agentId}-${lastSeq}`,
        agentId,
        agent: null,
        direction: request.direction,
        projection: "projected",
        reset: false,
        epoch: "epoch-1",
        window: { minSeq: 1, maxSeq: lastSeq, nextSeq: lastSeq + 1 },
        startCursor: entries[0] ? { epoch: "epoch-1", seq: Math.max(after + 1, 1) } : null,
        endCursor: lastSeq > 0 ? { epoch: "epoch-1", seq: lastSeq } : null,
        entries,
        error: null,
        hasNewer: false,
        hasOlder: false,
        staleCursor: false,
        gap: false,
      };
    }

    const requests: Array<{ agentId: string; direction: string }> = [];
    function fetch(agentId: string, request: ForwardRequest) {
      requests.push({ agentId, direction: request.direction });
      // As the host runtime does: the release epoch is taken when the page is requested.
      const requestedAtReleaseEpoch = owner?.readReleaseEpoch();
      const response = page(agentId, request);
      owner?.flushStreamAgent(agentId);
      owner?.applyTimelineResponse(response, requestedAtReleaseEpoch);
      return Promise.resolve({ hasNewer: false, endCursor: response.endCursor });
    }

    return {
      page,
      requests,
      get subscribed() {
        return subscribed;
      },
      attach(next: ViewedTimelineOwner) {
        owner = next;
      },
      append(agentId: string, event: DaemonEvent) {
        events.set(agentId, [...(events.get(agentId) ?? []), event]);
      },
      /** Sends a live event, including one already on the wire when the subscription ends. */
      deliver(agentId: string, event: DaemonEvent) {
        this.append(agentId, event);
        owner?.enqueueStreamEvent(agentId, {
          event: {
            type: "timeline",
            provider: "codex",
            item: { type: event.type, text: event.text, messageId: event.messageId },
          } as AgentStreamEventPayload,
          seq: event.seq,
          epoch: "epoch-1",
          timestamp: new Date("2026-12-11T10:00:01.000Z"),
        });
        owner?.flushStreamAgent(agentId);
      },
      ports: {
        observe: (agentIds: string[]) => {
          subscribed = agentIds;
          return { ready: Promise.resolve(), release: async () => undefined };
        },
        readCursor: () => undefined,
        fetchPage: fetch,
        fetchLatestTail: (agentId: string) => fetch(agentId, { ...planTimelineTailFetch() }),
        reportError: (error: unknown) => {
          throw error;
        },
      } satisfies ViewedTimelineOwnerPorts,
    };
  }

  function loadedRows(agentId: string) {
    const session = useSessionStore.getState().sessions[SERVER_ID];
    return [
      ...(session?.agentStreamTail.get(agentId) ?? []),
      ...(session?.agentStreamHead.get(agentId) ?? []),
    ].map((row) => ({ kind: row.kind, text: "text" in row ? row.text : null }));
  }

  async function open(owner: ViewedTimelineOwner, agentId: string): Promise<void> {
    owner.replaceVisibleAgentIds("workspace", [agentId]);
    await expect.poll(() => owner.getAgentTimelineStatus(agentId)).toBe("ready");
  }

  async function openOtherChats(
    owner: ViewedTimelineOwner,
    daemon: ReturnType<typeof createDaemon>,
    count: number,
  ): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      const agentId = `other-${String(index).padStart(2, "0")}`;
      daemon.append(agentId, {
        seq: 1,
        type: "assistant_message",
        text: agentId,
        messageId: agentId,
      });
      await open(owner, agentId);
    }
  }

  function createRetentionWorld(options: { connect?: boolean; seed?: CachedTimeline } = {}) {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const sqlite = createSqliteCache();
    sqlite.cache.setHosts([SERVER_ID]);
    if (options.seed) sqlite.cache.commitTimeline(SERVER_ID, options.seed.agentId, options.seed);
    const commits: string[] = [];
    const daemon = createDaemon();
    const owner = createViewedTimelineOwner({
      serverId: SERVER_ID,
      replica: createTimelineReplica({
        serverId: SERVER_ID,
        storage: {
          readTimeline: (serverId, agentId) => sqlite.cache.readTimeline(serverId, agentId),
          commitTimeline: (serverId, agentId, timeline) => {
            commits.push(agentId);
            sqlite.cache.commitTimeline(serverId, agentId, timeline);
          },
        },
        prepareAgent: async () => undefined,
      }),
      replaceDemandedAgentIds: () => undefined,
      ports: daemon.ports,
    });
    daemon.attach(owner);
    if (options.connect !== false) owner.setConnected(true);
    return {
      daemon,
      owner,
      sqlite,
      commits,
      close() {
        owner.dispose();
        sqlite.database.close();
      },
    };
  }

  it("releases a chat mid-turn and reopens it with every row exactly once", async () => {
    const { daemon, owner, close } = createRetentionWorld();
    try {
      daemon.append(AGENT_ID, {
        seq: 1,
        type: "user_message",
        text: "Question",
        messageId: "question",
      });
      daemon.append(AGENT_ID, {
        seq: 2,
        type: "assistant_message",
        text: "Part 1.",
        messageId: "reply",
      });
      await open(owner, AGENT_ID);
      useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
        taskSnapshot: [{ id: "task", text: "Write tests", completed: false }] as never,
      });
      expect(useSessionStore.getState().sessions[SERVER_ID]!.agentTasks.has(AGENT_ID)).toBe(true);
      daemon.deliver(AGENT_ID, {
        seq: 3,
        type: "assistant_message",
        text: " Part 2.",
        messageId: "reply",
      });
      expect(loadedRows(AGENT_ID)).toEqual([
        { kind: "user_message", text: "Question" },
        { kind: "assistant_message", text: "Part 1. Part 2." },
      ]);

      await openOtherChats(owner, daemon, 13);
      expect(daemon.subscribed).not.toContain(AGENT_ID);
      expect(loadedRows(AGENT_ID)).toEqual([]);
      // The checklist derived from the released rows goes with them.
      expect(useSessionStore.getState().sessions[SERVER_ID]!.agentTasks.has(AGENT_ID)).toBe(false);

      // Already on the wire when the subscription ended, and a page requested before release.
      daemon.deliver(AGENT_ID, {
        seq: 4,
        type: "assistant_message",
        text: " Part 3.",
        messageId: "reply",
      });
      owner.applyTimelineResponse(
        daemon.page(AGENT_ID, planTimelineCatchUpAfter({ epoch: "epoch-1", seq: 2 })),
      );
      expect(loadedRows(AGENT_ID)).toEqual([]);
      expect(
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID).status,
      ).toBe("cold");

      daemon.append(AGENT_ID, {
        seq: 5,
        type: "assistant_message",
        text: " END",
        messageId: "reply",
      });
      await open(owner, AGENT_ID);
      expect(daemon.subscribed).toContain(AGENT_ID);
      expect(loadedRows(AGENT_ID)).toEqual([
        { kind: "user_message", text: "Question" },
        { kind: "assistant_message", text: "Part 1. Part 2. Part 3. END" },
      ]);
    } finally {
      close();
    }
  });

  const image = {
    id: "local-image",
    mimeType: "image/png",
    storageType: "web-indexeddb" as const,
    storageKey: "local-image",
    createdAt: 0,
  };
  const attachments: UserMessageItem["attachments"] = [
    {
      type: "uploaded_file",
      id: "file-1",
      fileName: "spec.pdf",
      mimeType: "application/pdf",
      size: 10,
      path: "/tmp/spec.pdf",
    },
  ] as UserMessageItem["attachments"];
  const queue: QueuePresentation = {
    attachments: [
      { kind: "file", id: "queued-file", fileName: "notes.md", mimeType: "text/markdown", size: 4 },
    ],
  };

  // Neither the daemon nor the replica keeps these, so releasing the chat would lose them.
  it.each([
    { name: "locally stored images", presentation: { images: [image] } },
    { name: "attachments this client sent", presentation: { attachments } },
    { name: "a delivered queue item's attachments", presentation: { queue } },
  ])("keeps a chat whose sent message holds $name", async ({ presentation }) => {
    const { daemon, owner, close } = createRetentionWorld();
    try {
      daemon.append(AGENT_ID, {
        seq: 1,
        type: "user_message",
        text: "Review this",
        messageId: "question",
      });
      daemon.append(AGENT_ID, {
        seq: 2,
        type: "assistant_message",
        text: "Looking.",
        messageId: "reply",
      });
      await open(owner, AGENT_ID);
      const tail = useSessionStore.getState().sessions[SERVER_ID]!.agentStreamTail.get(AGENT_ID)!;
      useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
        tail: tail.map(
          (row): StreamItem =>
            row.kind === "user_message"
              ? Object.assign({}, row, { clientMessageId: "sent" }, presentation)
              : row,
        ),
      });
      const sentMessage = () =>
        [
          ...(useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail.get(AGENT_ID) ?? []),
          ...(useSessionStore.getState().sessions[SERVER_ID]?.agentStreamHead.get(AGENT_ID) ?? []),
        ].find((row): row is UserMessageItem => row.kind === "user_message");
      expect(sentMessage()).toMatchObject(presentation);

      await openOtherChats(owner, daemon, 14);
      expect(daemon.subscribed).not.toContain("other-00");
      expect(daemon.subscribed).toContain(AGENT_ID);

      await open(owner, AGENT_ID);
      expect(sentMessage()?.text).toBe("Review this");
      expect(sentMessage()).toMatchObject(presentation);
    } finally {
      close();
    }
  });

  it("keeps the stored resume range of a chat released before it caught up", async () => {
    const seed = cachedTimeline();
    const { daemon, owner, sqlite, close } = createRetentionWorld({ connect: false, seed });
    try {
      await sqlite.cache.flush();
      // Offline: the chat paints from the replica and waits to catch up.
      const loadedAgentIds = () => owner.listLoadedTimelines().map((chat) => chat.agentId);
      for (const agentId of [
        AGENT_ID,
        ...Array.from({ length: 13 }, (_, index) => `other-${index}`),
      ]) {
        owner.replaceVisibleAgentIds("workspace", [agentId]);
        await expect.poll(loadedAgentIds).toContain(agentId);
      }
      expect(loadedAgentIds()).not.toContain(AGENT_ID);
      await sqlite.cache.flush();
      // Nothing changed, so the seed it reopens from keeps its range and older history.
      expect(await sqlite.cache.readTimeline(SERVER_ID, AGENT_ID)).toEqual(seed);

      daemon.append(AGENT_ID, {
        seq: 4,
        type: "assistant_message",
        text: "cached",
        messageId: "cached",
      });
      daemon.append(AGENT_ID, { seq: 5, type: "assistant_message", text: "new", messageId: "new" });
      owner.setConnected(true);
      await open(owner, AGENT_ID);
      expect(daemon.requests.find((request) => request.agentId === AGENT_ID)?.direction).toBe(
        "after",
      );
    } finally {
      close();
    }
  });

  it("does not rewrite a synchronized chat that is unchanged since its last commit", async () => {
    const { daemon, owner, commits, close } = createRetentionWorld();
    try {
      daemon.append(AGENT_ID, { seq: 1, type: "assistant_message", text: "Hi", messageId: "hi" });
      await open(owner, AGENT_ID);
      owner.replaceVisibleAgentIds("workspace", []);
      const committed = commits.length;
      owner.evict([AGENT_ID]);
      expect(commits).toHaveLength(committed);
    } finally {
      close();
    }
  });

  it("drops a page requested before release that lands after the reopened chat caught up", async () => {
    const { daemon, owner, close } = createRetentionWorld();
    try {
      daemon.append(AGENT_ID, { seq: 1, type: "user_message", text: "Q", messageId: "q" });
      daemon.append(AGENT_ID, { seq: 2, type: "assistant_message", text: "A1", messageId: "a1" });
      await open(owner, AGENT_ID);
      // Requested before release (return to tail, a replacement refresh); its answer is late.
      const requestedAtReleaseEpoch = owner.readReleaseEpoch();
      const oldTailPage = daemon.page(AGENT_ID, planTimelineTailFetch());
      await openOtherChats(owner, daemon, 13);
      expect(daemon.subscribed).not.toContain(AGENT_ID);
      daemon.append(AGENT_ID, { seq: 3, type: "user_message", text: "Q2", messageId: "q2" });
      daemon.append(AGENT_ID, { seq: 4, type: "assistant_message", text: "A2", messageId: "a2" });
      await open(owner, AGENT_ID);
      const cursor = () =>
        useSessionStore.getState().sessions[SERVER_ID]?.agentTimelineCursor.get(AGENT_ID)?.endSeq;
      expect(cursor()).toBe(4);

      owner.flushStreamAgent(AGENT_ID);
      owner.applyTimelineResponse(oldTailPage, requestedAtReleaseEpoch);
      expect({ cursor: cursor(), rows: loadedRows(AGENT_ID).length }).toEqual({
        cursor: 4,
        rows: 4,
      });
    } finally {
      close();
    }
  });

  it("bounds the released chats it guards, keeping the most recent", async () => {
    const { daemon, owner, close } = createRetentionWorld();
    try {
      const released = Array.from({ length: 300 }, (_, index) => `released-${index}`);
      owner.evict(released);
      const lateEvent = { seq: 1, type: "assistant_message" as const, text: "late" };
      daemon.deliver(released[0]!, { ...lateEvent, messageId: "first" });
      daemon.deliver(released.at(-1)!, { ...lateEvent, messageId: "last" });
      expect(loadedRows(released[0]!)).toEqual([{ kind: "assistant_message", text: "late" }]);
      expect(loadedRows(released.at(-1)!)).toEqual([]);
    } finally {
      close();
    }
  });
});
