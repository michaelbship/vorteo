import React, { act, useMemo, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { useLoadOlderAgentHistory } from "@/hooks/use-load-older-agent-history";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { selectAgentTimelineState, useSessionStore, type Agent } from "@/stores/session-store";
import { processTimelineResponse } from "@/timeline/session-stream-reducers";
import type { TimelineResponsePayload } from "@/timeline/viewed-timeline-sync";
import type { StreamItem } from "@/types/stream";
import { useChatOutline, type ChatOutline } from "./chat-outline/use-chat-outline";
import { buildAgentStreamRenderModel } from "./model";
import { createStreamPresentation } from "./presentation";
import type { StreamSegmentRenderers, StreamViewportHandle } from "./strategy";
import { createWebStreamStrategy } from "./strategy-web";
import { useStreamHistoryWindow } from "./use-stream-history-window";

// No navigation container is mounted here; the app's other screen tests stub the router the same way.
vi.mock("expo-router", () => ({
  usePathname: () => "/",
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  router: { push: vi.fn(), replace: vi.fn(), navigate: vi.fn(), back: vi.fn() },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), navigate: vi.fn(), back: vi.fn() }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SERVER_ID = "browser-switched-scroll-host";
const AGENT_ID = "00000000-0000-4000-8000-00000000b501";
const PASSIVE_EPOCH = "e-hash-browser-scroll-260";
const EMPTY_TEXT = "Start chatting with this agent...";

interface SyntheticRow {
  seq: number;
  seqStart: number;
  seqEnd: number;
  timestamp: string;
  item: AgentTimelineItem;
}

function buildBrowserFixtureRows(total = 260): SyntheticRow[] {
  const rows: SyntheticRow[] = [];
  const baseMs = Date.parse("2026-12-08T18:00:13.209Z");
  let promptIdx = 0;

  for (let seq = 1; seq <= total; seq += 1) {
    const timestamp = new Date(baseMs + seq * 1000).toISOString();
    let item: AgentTimelineItem;
    if (seq === 130) {
      item = {
        type: "profile_switch",
        switchId: "browser-sw-1",
        reason: "manual",
        from: { provider: "codex", model: "gpt-5.4" },
        to: { provider: "claude", model: "sonnet" },
        carriedContextChars: 1200,
      };
    } else if (seq === total) {
      item = {
        type: "profile_switch",
        switchId: "browser-sw-2",
        reason: "manual",
        from: { provider: "claude", model: "sonnet" },
        to: { provider: "claude", model: "haiku" },
        carriedContextChars: 1400,
      };
    } else if (seq % 10 === 1) {
      promptIdx += 1;
      item = {
        type: "user_message",
        text: `Browser scroll prompt #${promptIdx} (seq ${seq})`,
        messageId: `browser-u-${seq}`,
      };
    } else if (seq % 2 === 0) {
      item = {
        type: "tool_call",
        callId: `browser-call-${seq}`,
        name: "read_file",
        status: "completed",
        detail: { type: "unknown", input: { seq }, output: `ok-${seq}` },
        error: null,
      };
    } else {
      item = {
        type: "assistant_message",
        text: `Browser scroll reply at seq ${seq} with enough vertical layout content to overflow the viewport.`,
      };
    }
    rows.push({ seq, seqStart: seq, seqEnd: seq, timestamp, item });
  }
  return rows;
}

function makePageResponse(
  rows: SyntheticRow[],
  epoch: string,
  request: {
    direction: "tail" | "before";
    cursor?: { epoch: string; seq: number };
    limit: number;
  },
): TimelineResponsePayload {
  const minSeq = rows.length > 0 ? rows[0]!.seq : 0;
  const maxSeq = rows.length > 0 ? rows[rows.length - 1]!.seq : 0;
  const turnStart = (index: number) => {
    let i = index;
    while (i > 0 && rows[i]!.item.type !== "user_message") i -= 1;
    return i;
  };

  let slice: SyntheticRow[] = [];
  let hasOlder = false;
  let hasNewer = false;

  if (request.direction === "tail") {
    const requested = Math.max(0, rows.length - request.limit);
    const start = turnStart(requested);
    slice = rows.slice(start);
    hasOlder = start > 0;
  } else {
    const endSeq = Math.min(maxSeq, (request.cursor?.seq ?? maxSeq + 1) - 1);
    const endIdx = Math.max(0, Math.min(rows.length, endSeq));
    const requested = Math.max(0, endIdx - request.limit);
    const start = turnStart(requested);
    slice = rows.slice(start, endIdx);
    hasOlder = start > 0;
    hasNewer = endIdx < rows.length;
  }

  return {
    requestId: "req-browser-sim",
    agentId: AGENT_ID,
    agent: null,
    direction: request.direction,
    projection: "projected",
    epoch,
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq, maxSeq, nextSeq: maxSeq + 1 },
    hasOlder,
    hasNewer,
    startCursor: slice.length > 0 ? { epoch, seq: slice[0]!.seqStart } : null,
    endCursor: slice.length > 0 ? { epoch, seq: slice[slice.length - 1]!.seqEnd } : null,
    error: null,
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

function applyPayloadToStore(payload: TimelineResponsePayload): void {
  const store = useSessionStore.getState();
  const session = store.sessions[SERVER_ID];
  const timeline = selectAgentTimelineState(session, AGENT_ID);
  const currentCursor = timeline.status === "synced" ? (timeline.range ?? undefined) : undefined;
  const result = processTimelineResponse({
    payload,
    currentTail: timeline.status === "cold" ? [] : timeline.items,
    currentHead: session?.agentStreamHead.get(AGENT_ID) ?? [],
    currentCursor,
    isInitializing: payload.direction === "tail" && !currentCursor,
    hasActiveInitDeferred: payload.direction === "tail" && !currentCursor,
    initRequestDirection: "tail",
    sendingClientMessageIds: [],
  });
  store.applyAgentTimelineResponseState(SERVER_ID, AGENT_ID, {
    items: result.tail,
    head: result.head,
    range: result.cursorChanged ? (result.cursor ?? null) : (currentCursor ?? null),
    older: result.older,
    newer: payload.hasNewer,
    synchronized: true,
    acknowledgedClientMessageIds: result.acknowledgedClientMessageIds,
  });
}

function seedAgent(): Agent {
  const agent: Agent = {
    serverId: SERVER_ID,
    id: AGENT_ID,
    provider: "claude",
    status: "closed",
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
    title: "Browser Scroll Coordinator",
    cwd: "/workspace/browser-scroll",
    workspaceId: "ws-browser-scroll",
    model: "haiku",
    parentAgentId: null,
    labels: {},
  };
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, {} as never);
  store.setAgents(SERVER_ID, new Map([[AGENT_ID, agent]]));
  return agent;
}

const HARNESS_CONTAINER_STYLE: React.CSSProperties = {
  width: 820,
  height: 520,
  display: "flex",
  flexDirection: "column",
};
const ROW_STYLE: React.CSSProperties = {
  minHeight: 56,
  padding: "8px 12px",
  boxSizing: "border-box",
};

let latestHarnessWindowStarts: number[] = [];
let latestHarnessOutline: ChatOutline | null = null;

function renderStreamRow(item: StreamItem) {
  if (item.kind === "user_message") {
    return (
      <div style={ROW_STYLE} data-testid={`stream-row-${item.id}`}>
        {item.text}
      </div>
    );
  }
  if (item.kind === "assistant_message") {
    return (
      <div style={ROW_STYLE} data-testid={`stream-row-${item.id}`}>
        {item.text}
      </div>
    );
  }
  if (item.kind === "profile_switch") {
    return (
      <div style={ROW_STYLE} data-testid={`profile-switch-${item.switchId}`}>
        {`Switched profile (${item.switchId})`}
      </div>
    );
  }
  return (
    <div style={ROW_STYLE} data-testid={`stream-row-${item.id}`}>
      {item.kind}
    </div>
  );
}

function WebStreamScrollHarness({ enableOutline = false }: { enableOutline?: boolean }) {
  const streamItems = useSessionStore(
    (state) => state.sessions[SERVER_ID]?.agentStreamTail.get(AGENT_ID) ?? [],
  );
  const timelineEpoch = useSessionStore(
    (state) => state.sessions[SERVER_ID]?.agentTimelineCursor.get(AGENT_ID)?.epoch ?? null,
  );
  const {
    hasOlder: hasRemoteOlder,
    isLoadingOlder,
    progressKey: remoteProgressKey,
    loadOlder: loadRemoteOlder,
  } = useLoadOlderAgentHistory({
    serverId: SERVER_ID,
    agentId: AGENT_ID,
  });

  const historyWindow = useStreamHistoryWindow({
    agentId: AGENT_ID,
    items: streamItems,
    loadRemoteOlder,
  });
  if (latestHarnessWindowStarts.at(-1) !== historyWindow.start) {
    latestHarnessWindowStarts.push(historyWindow.start);
  }

  const mountedTail = useMemo(
    () => (historyWindow.start > 0 ? streamItems.slice(historyWindow.start) : streamItems),
    [historyWindow.start, streamItems],
  );
  const present = useMemo(() => createStreamPresentation(), []);
  const presentation = useMemo(
    () =>
      present({
        tail: mountedTail,
        head: [],
        transform: undefined,
        display: "collapseTurns",
        expandedTurnHostIds: new Set(),
        isTurnActive: false,
      }),
    [mountedTail, present],
  );
  const renderModel = useMemo(
    () =>
      buildAgentStreamRenderModel({
        isTurnActive: false,
        activeTurnStartedAt: null,
        tail: presentation.tail,
        head: presentation.head,
        platform: "web",
        isMobileBreakpoint: false,
      }),
    [presentation.head, presentation.tail],
  );
  const strategy = useMemo(() => createWebStreamStrategy({ isMobileBreakpoint: false }), []);
  const viewportRef = useRef<StreamViewportHandle | null>(null);
  const chatOutline = useChatOutline({
    agentId: AGENT_ID,
    serverId: SERVER_ID,
    timelineEpoch,
    tail: streamItems,
    head: undefined,
    enabled: enableOutline,
    viewportRef,
    onJumpError: () => undefined,
    revealLoadedMessage: historyWindow.revealLoadedHistory,
  });
  if (enableOutline) {
    latestHarnessOutline = chatOutline;
  }
  const renderers = useMemo<StreamSegmentRenderers>(
    () => ({
      renderHistoryVirtualizedRow: renderStreamRow,
      renderHistoryMountedRow: renderStreamRow,
      renderLiveHeadRow: renderStreamRow,
      renderLiveAuxiliary: () => null,
    }),
    [],
  );

  const hasOlderHistory = historyWindow.hasLocalHistory || hasRemoteOlder;
  const olderHistoryProgressKey =
    remoteProgressKey !== null ? `${remoteProgressKey}:${historyWindow.start}` : null;
  const isEmpty =
    renderModel.segments.historyVirtualized.length === 0 &&
    renderModel.segments.historyMounted.length === 0 &&
    renderModel.segments.liveHead.length === 0;
  const listEmptyComponent = isEmpty ? (
    <div data-testid="agent-stream-empty">{EMPTY_TEXT}</div>
  ) : null;

  return (
    <div style={HARNESS_CONTAINER_STYLE}>
      {strategy.render({
        readingRowReplacements: presentation.readingRowReplacements,
        agentId: AGENT_ID,
        segments: renderModel.segments,
        boundary: renderModel.boundary,
        renderers,
        listEmptyComponent,
        viewportRef,
        routeBottomAnchorRequest: null,
        isAuthoritativeHistoryReady: true,
        onNearBottomChange: () => undefined,
        onNearHistoryStart: historyWindow.loadOlder,
        isLoadingOlderHistory: isLoadingOlder,
        hasOlderHistory,
        olderHistoryProgressKey,
        scrollEnabled: true,
        contentMaxWidth: 800,
        listStyle: null,
        baseListContentContainerStyle: null,
        forwardListContentContainerStyle: null,
      })}
    </div>
  );
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(async () => {
  await page.viewport(1024, 768);
  vi.stubGlobal("React", React);
  latestHarnessWindowStarts = [];
  latestHarnessOutline = null;
  container = document.createElement("div");
  container.style.width = "820px";
  container.style.height = "520px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => {
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
  useSessionStore.getState().clearSession(SERVER_ID);
});

describe("App Suite B (Browser): real strategy-web virtualized DOM scroll pagination", () => {
  it("1. scrolls up smoothly through local window and remote before pages to seq 1 with zero blank/empty states", async () => {
    const rows = buildBrowserFixtureRows(260);
    seedAgent();
    const initialTail = makePageResponse(rows, PASSIVE_EPOCH, { direction: "tail", limit: 40 });
    applyPayloadToStore(initialTail);

    const beforeCalls: Array<{ epoch: string; seq: number }> = [];
    vi.spyOn(getHostRuntimeStore(), "fetchAgentTimeline").mockImplementation(
      async (_serverId, _agentId, request) => {
        if (request?.direction === "before" && request.cursor) {
          beforeCalls.push({ epoch: request.cursor.epoch, seq: request.cursor.seq });
          const payload = makePageResponse(rows, PASSIVE_EPOCH, {
            direction: "before",
            cursor: request.cursor,
            limit: request.limit ?? 40,
          });
          applyPayloadToStore(payload);
          return payload as never;
        }
        return initialTail as never;
      },
    );

    await act(async () => {
      root!.render(<WebStreamScrollHarness />);
    });

    const scrollEl = container!.querySelector<HTMLDivElement>('[data-testid="agent-chat-scroll"]');
    expect(scrollEl).not.toBeNull();
    expect(container!.textContent).not.toContain(EMPTY_TEXT);
    // Initial tail (~40-50 items) starts with a non-zero local history window (> 20 items).
    expect(latestHarnessWindowStarts[0]).toBeGreaterThan(0);

    // Repeatedly scroll to the top of the real virtualized viewport until all older pages load to seq 1.
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const session = useSessionStore.getState().sessions[SERVER_ID]!;
      const startSeq = session.agentTimelineCursor.get(AGENT_ID)?.startSeq ?? 0;
      const hasOlder = session.agentTimelineHasOlder.get(AGENT_ID) === true;
      expect(container!.textContent).not.toContain(EMPTY_TEXT);
      expect(session.agentStreamTail.get(AGENT_ID)?.length ?? 0).toBeGreaterThan(0);

      if (!hasOlder && startSeq === 1 && latestHarnessWindowStarts.at(-1) === 0) {
        break;
      }

      await act(async () => {
        scrollEl!.dispatchEvent(new WheelEvent("wheel", { deltaY: -240, bubbles: true }));
        scrollEl!.scrollTop = 0;
        scrollEl!.dispatchEvent(new Event("scroll", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 120));
      });
    }

    const finalSession = useSessionStore.getState().sessions[SERVER_ID]!;
    const finalItems = finalSession.agentStreamTail.get(AGENT_ID) ?? [];
    expect(latestHarnessWindowStarts.at(-1)).toBe(0);
    expect(finalSession.agentTimelineCursor.get(AGENT_ID)?.epoch).toBe(PASSIVE_EPOCH);
    expect(finalSession.agentTimelineCursor.get(AGENT_ID)?.startSeq).toBe(1);
    expect(finalSession.agentTimelineHasOlder.get(AGENT_ID)).toBe(false);
    expect(finalItems).toHaveLength(260);
    expect(beforeCalls.length).toBeGreaterThanOrEqual(4);
    expect(
      finalItems
        .filter((item) => item.kind === "profile_switch")
        .map((item) => (item.kind === "profile_switch" ? item.switchId : "")),
    ).toEqual(["browser-sw-1", "browser-sw-2"]);
    expect(container!.textContent).not.toContain(EMPTY_TEXT);
  });

  it("2. negative control: empty reset:true response on scroll-up wipes visible stream and renders empty state", async () => {
    const rows = buildBrowserFixtureRows(100);
    seedAgent();
    const initialTail = makePageResponse(rows, PASSIVE_EPOCH, { direction: "tail", limit: 40 });
    applyPayloadToStore(initialTail);

    // Simulate unfixed daemon whose live store was wiped to 0 rows under a new UUID epoch:
    // scrolling up sends E_hash cursor -> server returns { reset: true, staleCursor: true, entries: [] }.
    let wipedSent = false;
    vi.spyOn(getHostRuntimeStore(), "fetchAgentTimeline").mockImplementation(
      async (_serverId, _agentId, request) => {
        if (request?.direction === "before") {
          wipedSent = true;
          const emptyResetPayload: TimelineResponsePayload = {
            requestId: "req-empty-reset",
            agentId: AGENT_ID,
            agent: null,
            direction: "before",
            projection: "projected",
            epoch: "e-empty-unfixed-wipe",
            reset: true,
            staleCursor: true,
            gap: false,
            window: { minSeq: 0, maxSeq: 0, nextSeq: 1 },
            hasOlder: false,
            hasNewer: false,
            startCursor: null,
            endCursor: null,
            error: null,
            entries: [],
          };
          applyPayloadToStore(emptyResetPayload);
          return emptyResetPayload as never;
        }
        return initialTail as never;
      },
    );

    await act(async () => {
      root!.render(<WebStreamScrollHarness />);
    });

    const scrollEl = container!.querySelector<HTMLDivElement>('[data-testid="agent-chat-scroll"]');
    expect(scrollEl).not.toBeNull();
    expect(
      useSessionStore.getState().sessions[SERVER_ID]!.agentStreamTail.get(AGENT_ID)!.length,
    ).toBeGreaterThan(0);
    expect(container!.textContent).not.toContain(EMPTY_TEXT);

    // Scroll up repeatedly to first reveal local window, then trigger the remote `before` fetch.
    for (let attempt = 0; attempt < 12; attempt += 1) {
      if (wipedSent) break;
      await act(async () => {
        scrollEl!.dispatchEvent(new WheelEvent("wheel", { deltaY: -240, bubbles: true }));
        scrollEl!.scrollTop = 0;
        scrollEl!.dispatchEvent(new Event("scroll", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 120));
      });
    }

    expect(wipedSent).toBe(true);
    expect(useSessionStore.getState().sessions[SERVER_ID]!.agentStreamTail.get(AGENT_ID)).toEqual(
      [],
    );
    await expect.poll(() => container!.textContent ?? "", { timeout: 3000 }).toContain(EMPTY_TEXT);
  });

  it("3. useChatOutline jumps to older prompt on passive epoch and adopts new epoch on mergeWindow reset without wedging", async () => {
    const rows = buildBrowserFixtureRows(260);
    seedAgent();
    const initialTail = makePageResponse(rows, PASSIVE_EPOCH, { direction: "tail", limit: 40 });
    applyPayloadToStore(initialTail);

    const promptIndex = rows
      .filter((row) => row.item.type === "user_message")
      .map((row) => ({
        seq: row.seq,
        text: row.item.type === "user_message" ? row.item.text : "",
        timestamp: row.timestamp,
      }));

    let activeEpoch = PASSIVE_EPOCH;
    vi.spyOn(getHostRuntimeStore(), "getClient").mockReturnValue({
      listAgentTimelinePrompts: async () => ({
        agentId: AGENT_ID,
        epoch: activeEpoch,
        prompts: promptIndex,
      }),
    } as never);

    vi.spyOn(getHostRuntimeStore(), "fetchAgentTimeline").mockImplementation(
      async (_serverId, _agentId, request) => {
        if (request?.direction === "before" && request.cursor) {
          const stale = request.cursor.epoch !== activeEpoch;
          const payload = makePageResponse(rows, activeEpoch, {
            direction: stale ? "tail" : "before",
            cursor: stale ? undefined : request.cursor,
            limit: request.limit ?? 40,
          });
          const fullPayload: TimelineResponsePayload = {
            ...payload,
            direction: "before",
            reset: stale,
            staleCursor: stale,
            mergeWindow: request.mergeWindow === true,
          };
          applyPayloadToStore(fullPayload);
          return fullPayload as never;
        }
        return initialTail as never;
      },
    );

    const hasLoadedSeq = (targetSeq: number) => {
      const items = useSessionStore.getState().sessions[SERVER_ID]?.agentStreamTail.get(AGENT_ID);
      return items?.some((item) => item.timelineCursor?.seq === targetSeq) ?? false;
    };

    await act(async () => {
      root!.render(<WebStreamScrollHarness enableOutline />);
    });

    await expect
      .poll(() => latestHarnessOutline?.prompts.length ?? 0, { timeout: 3000 })
      .toBe(promptIndex.length);

    // Jump to an older prompt (seq 11) via Chat Outline mergeWindow on passive epoch.
    await act(async () => {
      latestHarnessOutline!.jumpToPrompt(11);
    });
    await expect.poll(() => hasLoadedSeq(11), { timeout: 3000 }).toBe(true);
    expect(container!.textContent).not.toContain(EMPTY_TEXT);

    // Now simulate server force-rehydrating to a new epoch mid-session; a subsequent outline
    // jump returns { mergeWindow: true, reset: true, staleCursor: true, epoch: "e-rehydrated-2" }
    // and the client MUST adopt the new epoch instead of wedging on PASSIVE_EPOCH (Bug B3 client).
    activeEpoch = "e-rehydrated-2";
    await act(async () => {
      latestHarnessOutline!.jumpToPrompt(51);
    });
    await expect
      .poll(
        () =>
          useSessionStore.getState().sessions[SERVER_ID]?.agentTimelineCursor.get(AGENT_ID)?.epoch,
        { timeout: 3000 },
      )
      .toBe("e-rehydrated-2");
    expect(
      useSessionStore.getState().sessions[SERVER_ID]!.agentStreamTail.get(AGENT_ID)!.length,
    ).toBeGreaterThan(0);
    expect(container!.textContent).not.toContain(EMPTY_TEXT);
  });
});
