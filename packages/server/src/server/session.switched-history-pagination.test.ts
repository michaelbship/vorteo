import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentTaskItem, AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { describe, expect, test, vi } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { ensureAgentLoaded } from "./agent/agent-loading.js";
import { AgentManager } from "./agent/agent-manager.js";
import type {
  AgentClient,
  AgentCreateSessionOptions,
  AgentLaunchContext,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
} from "./agent/agent-sdk-types.js";
import { AgentStorage, type StoredAgentRecord } from "./agent/agent-storage.js";
import type { SwitchHistoryEvent } from "./agent/profile-switch/history.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { Session } from "./session.js";
import { createTestAgentClient } from "./test-utils/fake-agent-client.js";
import {
  asCheckoutDiffManager,
  asDaemonConfigStore,
  asDownloadTokenStore,
  asPushNotifications,
  asScheduleService,
  asSessionLogger,
  createAgentMessageDeliveryStub,
  createMessageReceiptsStub,
  createProviderSnapshotManagerStub,
  createTestCreationService,
  filterByType,
} from "./test-utils/session-stubs.js";
import { createNoopWorkspaceGitService } from "./test-utils/workspace-git-service-stub.js";
import { WorkspaceAutoName } from "./workspace-auto-name.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "./workspace-registry.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";

const AGENT_ID = "00000000-0000-4000-8000-00000000db19";
const WORKSPACE_ID = "ws-switched-history";
const SWITCH_0_ID = "00000000-0000-4000-8000-0000000000a0";
const SWITCH_1_ID = "00000000-0000-4000-8000-0000000000a1";
const SWITCH_2_ID = "00000000-0000-4000-8000-0000000000a2";
const CREATED_AT = "2026-12-08T18:00:13.209Z";
const UPDATED_AT = "2026-12-10T15:00:19.976Z";
const SHARED_CROSS_TURN_CALL_ID = "call-shared-across-turns-2068-2071";

function createHandlelessLazyClient(provider: string): {
  client: AgentClient;
  getCreateSessionCalls: () => number;
} {
  const base = createTestAgentClient(provider);
  let createSessionCalls = 0;
  const originalCreate = base.createSession.bind(base);
  base.createSession = async (
    config: AgentSessionConfig,
    options?: AgentCreateSessionOptions,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> => {
    createSessionCalls += 1;
    const session = await originalCreate(config, options, launchContext);
    // Lazy-session provider starts with no native session handle until a turn runs.
    session.describePersistence = () => null;
    session.getRuntimeInfo = () => ({
      provider,
      sessionId: null,
      model: config.model ?? null,
      modeId: config.modeId ?? null,
    });
    session.streamHistory = async function* (): AsyncGenerator<AgentStreamEvent> {};
    return session;
  };
  return {
    client: base,
    getCreateSessionCalls: () => createSessionCalls,
  };
}

function isoAt(baseMs: number, offsetSec: number): string {
  return new Date(baseMs + offsetSec * 1000).toISOString();
}

function makeToolCall(callId: string, name: string, output: string): AgentTimelineItem {
  return {
    type: "tool_call",
    callId,
    name,
    status: "completed",
    detail: { type: "unknown", input: { callId }, output },
    error: null,
  };
}

type ProfileSwitchItem = Extract<AgentTimelineItem, { type: "profile_switch" }>;

function specialSegment1Item(
  nextSeq: number,
  switch0Marker: ProfileSwitchItem,
): AgentTimelineItem | null {
  if (nextSeq === 500) return switch0Marker;
  if (nextSeq === 800) {
    return {
      type: "todo",
      items: [
        {
          id: "provider-task-1",
          text: "Provider tracked step",
          completed: false,
          status: "in_progress",
          source: "provider",
        },
      ],
    };
  }
  if (nextSeq === 1200) {
    return {
      type: "compaction",
      status: "completed",
      trigger: "auto",
      preTokens: 90_000,
    };
  }
  return null;
}

interface Segment1State {
  events: SwitchHistoryEvent[];
  userCount: number;
  assistantCount: number;
  reasoningCount: number;
  toolCount: number;
  turnIdCount: number;
  turnNumber: number;
}

function pushSegment1Event(
  state: Segment1State,
  baseMs: number,
  item: AgentTimelineItem,
  turnId?: string,
): void {
  const seq = state.events.length + 1;
  if (turnId) state.turnIdCount += 1;
  state.events.push({
    timestamp: isoAt(baseMs, seq * 10),
    item,
    ...(turnId ? { turnId } : {}),
  });
}

function fillSegment1Prefix(
  state: Segment1State,
  baseMs: number,
  switch0Marker: ProfileSwitchItem,
): void {
  while (state.events.length < 2067) {
    const nextSeq = state.events.length + 1;
    const special = specialSegment1Item(nextSeq, switch0Marker);
    if (special) {
      pushSegment1Event(state, baseMs, special);
      continue;
    }

    const lastType = state.events[state.events.length - 1]?.item.type;
    if (
      state.userCount < 100 &&
      (state.events.length === 0 || (state.events.length % 20 === 0 && lastType !== "user_message"))
    ) {
      state.userCount += 1;
      state.turnNumber += 1;
      const tid =
        nextSeq >= 1588 && state.turnIdCount < 480
          ? `foreground-turn-${state.turnNumber}`
          : undefined;
      const needle = state.userCount === 25 ? " needle-segment-one-anchor" : "";
      pushSegment1Event(
        state,
        baseMs,
        {
          type: "user_message",
          text: `Segment 1 prompt #${state.userCount}${needle}`,
          messageId: `msg-u1-${state.userCount}`,
        },
        tid,
      );
      continue;
    }

    const currentTurnId =
      nextSeq >= 1588 && state.turnIdCount < 480
        ? `foreground-turn-${state.turnNumber}`
        : undefined;
    appendSegment1TurnBodyItem(state, baseMs, lastType, currentTurnId);
  }
}

function appendSegment1TurnBodyItem(
  state: Segment1State,
  baseMs: number,
  lastType: AgentTimelineItem["type"] | undefined,
  turnId: string | undefined,
): void {
  if (lastType === "reasoning" || lastType === "assistant_message") {
    state.toolCount += 1;
    pushSegment1Event(
      state,
      baseMs,
      makeToolCall(`call-s1-${state.toolCount}`, "read_file", `ok-${state.toolCount}`),
      turnId,
    );
    return;
  }

  const remainingBeforeProbe = 2067 - state.events.length;
  const remainingReasoning = 492 - state.reasoningCount;
  const remainingAssistant = 331 - state.assistantCount;
  if (
    remainingReasoning > 0 &&
    (state.events.length % 4 === 1 || remainingReasoning >= remainingBeforeProbe / 3)
  ) {
    state.reasoningCount += 1;
    pushSegment1Event(
      state,
      baseMs,
      { type: "reasoning", text: `Reasoning step #${state.reasoningCount}` },
      turnId,
    );
  } else if (
    remainingAssistant > 0 &&
    (state.events.length % 6 === 3 || remainingAssistant >= remainingBeforeProbe / 3)
  ) {
    state.assistantCount += 1;
    const needle = state.assistantCount === 150 ? " needle-segment-one-reply" : "";
    pushSegment1Event(
      state,
      baseMs,
      { type: "assistant_message", text: `Assistant response #${state.assistantCount}${needle}` },
      turnId,
    );
  } else {
    state.toolCount += 1;
    pushSegment1Event(
      state,
      baseMs,
      makeToolCall(`call-s1-${state.toolCount}`, "run_command", `out-${state.toolCount}`),
      turnId,
    );
  }
}

function buildSegment1Events(
  baseMs: number,
  switch0Marker: ProfileSwitchItem,
  switch1Marker: ProfileSwitchItem,
): SwitchHistoryEvent[] {
  const state: Segment1State = {
    events: [],
    userCount: 0,
    assistantCount: 0,
    reasoningCount: 0,
    toolCount: 0,
    turnIdCount: 0,
    turnNumber: 1,
  };
  fillSegment1Prefix(state, baseMs, switch0Marker);

  // Exact seq 2068..2071 cross-turn duplicate callId probe across user_message boundary.
  expect(state.events.length).toBe(2067);
  state.toolCount += 1;
  pushSegment1Event(
    state,
    baseMs,
    makeToolCall(SHARED_CROSS_TURN_CALL_ID, "run_command", "turn-47-output"),
    "foreground-turn-47",
  );
  state.userCount += 1;
  pushSegment1Event(
    state,
    baseMs,
    {
      type: "user_message",
      text: "Turn 48 follow-up prompt after shared callId",
      messageId: "msg-turn-48",
    },
    "foreground-turn-48",
  );
  state.reasoningCount += 1;
  pushSegment1Event(
    state,
    baseMs,
    { type: "reasoning", text: "Turn 48 thought" },
    "foreground-turn-48",
  );
  state.toolCount += 1;
  pushSegment1Event(
    state,
    baseMs,
    makeToolCall(SHARED_CROSS_TURN_CALL_ID, "run_command", "turn-48-output"),
    "foreground-turn-48",
  );

  while (state.events.length < 2226) {
    const lastType = state.events[state.events.length - 1]?.item.type;
    if (lastType === "reasoning" || lastType === "assistant_message") {
      state.toolCount += 1;
      pushSegment1Event(
        state,
        baseMs,
        makeToolCall(`call-s1-${state.toolCount}`, "read_file", `ok-${state.toolCount}`),
      );
    } else if (state.reasoningCount < 493) {
      state.reasoningCount += 1;
      pushSegment1Event(state, baseMs, {
        type: "reasoning",
        text: `Reasoning step #${state.reasoningCount}`,
      });
    } else if (state.assistantCount < 331) {
      state.assistantCount += 1;
      pushSegment1Event(state, baseMs, {
        type: "assistant_message",
        text: `Assistant response #${state.assistantCount}`,
      });
    } else {
      state.toolCount += 1;
      pushSegment1Event(
        state,
        baseMs,
        makeToolCall(`call-s1-${state.toolCount}`, "run_command", `out-${state.toolCount}`),
      );
    }
  }

  pushSegment1Event(state, baseMs, switch1Marker);
  expect(state.events).toHaveLength(2227);
  expect(state.userCount).toBe(101);
  expect(state.assistantCount).toBe(331);
  expect(state.reasoningCount).toBe(493);
  expect(state.toolCount).toBe(1298);
  expect(state.turnIdCount).toBe(484);
  return state.events;
}

function buildSegment2Events(switch2Marker: ProfileSwitchItem): SwitchHistoryEvent[] {
  const seg2: SwitchHistoryEvent[] = [];
  const seg2BaseMs = Date.parse("2026-12-10T14:20:44.946Z");
  let s2Users = 0;
  let s2Assistants = 0;
  let s2Reasonings = 0;
  let s2Tools = 0;

  const pushSeg2 = (item: AgentTimelineItem) => {
    seg2.push({
      timestamp: isoAt(seg2BaseMs, (seg2.length + 1) * 20),
      item,
    });
  };

  while (seg2.length < 94) {
    const lastType = seg2[seg2.length - 1]?.item.type;
    if (s2Users < 3 && (seg2.length === 0 || seg2.length === 30 || seg2.length === 60)) {
      s2Users += 1;
      const needle = s2Users === 2 ? " needle-segment-two-anchor" : "";
      pushSeg2({
        type: "user_message",
        text: `Segment 2 prompt #${s2Users}${needle}`,
        messageId: `msg-u2-${s2Users}`,
      });
    } else if (lastType === "reasoning" || lastType === "assistant_message") {
      s2Tools += 1;
      pushSeg2(makeToolCall(`call-s2-${s2Tools}`, "read_file", `s2-ok-${s2Tools}`));
    } else if (s2Reasonings < 26) {
      s2Reasonings += 1;
      pushSeg2({ type: "reasoning", text: `Segment 2 thought #${s2Reasonings}` });
    } else if (s2Assistants < 5) {
      s2Assistants += 1;
      const needle = s2Assistants === 3 ? " needle-segment-two-reply" : "";
      pushSeg2({
        type: "assistant_message",
        text: `Segment 2 assistant #${s2Assistants}${needle}`,
      });
    } else {
      s2Tools += 1;
      pushSeg2(makeToolCall(`call-s2-${s2Tools}`, "run_command", `s2-out-${s2Tools}`));
    }
  }
  seg2.push({ timestamp: UPDATED_AT, item: switch2Marker });
  expect(seg2).toHaveLength(95);
  expect(s2Users).toBe(3);
  expect(s2Assistants).toBe(5);
  expect(s2Reasonings).toBe(26);
  expect(s2Tools).toBe(60);
  return seg2;
}

/**
 * Builds a deterministic on-disk fixture matching a 3-switch, handle-less thread with 2,322
 * retained switch-history events across two chained `.segment.jsonl` files (2,227 + 95),
 * including 484 events carrying `turnId`, adjacent cross-turn `tool_call`s sharing a `callId`
 * across a `user_message` boundary (seqs 2068..2071), a `todo` event + Vorteo/provider tasks,
 * a `compaction` event, and searchable needles in both segments.
 */
async function createMultiSwitchHandlelessFixture(storage: AgentStorage, cwd: string) {
  const baseMs = Date.parse(CREATED_AT);
  const switch0Marker: ProfileSwitchItem = {
    type: "profile_switch",
    switchId: SWITCH_0_ID,
    reason: "manual",
    from: { provider: "codex", model: "gpt-5.4-mini" },
    to: { provider: "codex", model: "gpt-5.4" },
    carriedContextChars: 0,
    nativeSession: true,
  };
  const switch1Marker: ProfileSwitchItem = {
    type: "profile_switch",
    switchId: SWITCH_1_ID,
    reason: "manual",
    from: { provider: "codex", model: "gpt-5.4" },
    to: { provider: "claude", model: "sonnet" },
    carriedContextChars: 1200,
  };
  const switch2Marker: ProfileSwitchItem = {
    type: "profile_switch",
    switchId: SWITCH_2_ID,
    reason: "manual",
    from: { provider: "claude", model: "sonnet" },
    to: { provider: "claude", model: "haiku" },
    carriedContextChars: 1400,
  };

  const seg1 = buildSegment1Events(baseMs, switch0Marker, switch1Marker);
  const seg2 = buildSegment2Events(switch2Marker);

  await storage.switchHistory.writeSegment(AGENT_ID, {
    switchId: SWITCH_1_ID,
    previousSwitchId: null,
    events: seg1,
  });
  await storage.switchHistory.writeSegment(AGENT_ID, {
    switchId: SWITCH_2_ID,
    previousSwitchId: SWITCH_1_ID,
    events: seg2,
  });

  const storedTasks: AgentTaskItem[] = [
    {
      id: "vorteo-task-1",
      text: "Verify pagination end to end",
      completed: false,
      status: "in_progress",
      source: "vorteo",
    },
    {
      id: "provider-task-1",
      text: "Provider tracked step",
      completed: false,
      status: "in_progress",
      source: "provider",
    },
  ];

  const record: StoredAgentRecord = {
    id: AGENT_ID,
    provider: "claude",
    cwd,
    workspaceId: WORKSPACE_ID,
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
    lastActivityAt: UPDATED_AT,
    lastUserMessageAt: "2026-12-10T14:55:00.000Z",
    title: "Multi-Switch Coordinator",
    labels: { role: "coordinator", "handoff-from": "parent-thread" },
    owner: { kind: "owner" },
    lastStatus: "closed",
    lastModeId: "bypassPermissions",
    config: {
      provider: "claude",
      cwd,
      model: "haiku",
      modeId: "bypassPermissions",
    },
    runtimeInfo: {
      provider: "claude",
      sessionId: null,
      model: "haiku",
      modeId: "bypassPermissions",
    },
    features: [],
    persistence: null,
    requiresAttention: true,
    attentionReason: "finished",
    attentionTimestamp: UPDATED_AT,
    tasks: storedTasks,
    profileSwitches: [
      { switchedAt: "2026-12-08T20:00:00.000Z", marker: switch0Marker },
      { switchedAt: "2026-12-09T05:22:26.474Z", marker: switch1Marker },
      { switchedAt: UPDATED_AT, marker: switch2Marker },
    ],
    archivedAt: null,
  };
  await storage.upsert(record);
  await storage.flush();

  return { record, storedTasks, switch1Marker, switch2Marker };
}

function createHarness(root: string) {
  const logger = createTestLogger();
  const storage = new AgentStorage(path.join(root, "agents"), logger);
  const claudeHarness = createHandlelessLazyClient("claude");
  const codexHarness = createHandlelessLazyClient("codex");
  const clients: Record<string, AgentClient> = {
    claude: claudeHarness.client,
    codex: codexHarness.client,
  };
  const manager = new AgentManager({
    clients,
    providerDefinitions: {
      claude: { enabled: true },
      codex: { enabled: true },
    },
    registry: storage,
    logger,
  });

  const emitted: SessionOutboundMessage[] = [];
  const providers = createProviderSnapshotManagerStub();
  providers.listRegisteredProviderIds.mockReturnValue(["claude", "codex"]);
  providers.getAgentManagerProviderState.mockReturnValue({
    clients,
    providerDefinitions: {
      claude: { enabled: true },
      codex: { enabled: true },
    },
  });

  const workspaceRecord = createPersistedWorkspaceRecord({
    workspaceId: WORKSPACE_ID,
    projectId: "prj_switched_history",
    cwd: root,
    kind: "directory",
    displayName: "switched-history",
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
  });
  const workspaceRegistry = {
    initialize: async () => {},
    existsOnDisk: async () => true,
    list: async () => [workspaceRecord],
    get: async (id: string) => (id === WORKSPACE_ID ? workspaceRecord : null),
    update: async () => workspaceRecord,
    upsert: async () => {},
    archive: async () => {},
    remove: async () => {},
  };
  const session = new Session({
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    messageReceipts: createMessageReceiptsStub(),
    agentMessages: createAgentMessageDeliveryStub(),
    creationService: createTestCreationService(),
    clientId: "switched-history-test-client",
    permissions: OWNER_PERMISSIONS,
    appVersion: null,
    clientCapabilities: Object.fromEntries(Object.values(CLIENT_CAPS).map((cap) => [cap, true])),
    onMessage: (message) => emitted.push(message),
    logger: asSessionLogger(logger),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    paseoHome: root,
    agentManager: manager,
    agentStorage: storage,
    projectRegistry: {
      initialize: async () => {},
      existsOnDisk: async () => true,
      list: async () => [],
      get: async () => null,
      getOrCreateActiveByRoot: async (input) =>
        createPersistedProjectRecord({
          projectId: "prj_switched_history",
          rootPath: input.rootPath,
          kind: input.kind,
          displayName: input.displayName,
          createdAt: input.timestamp,
          updatedAt: input.timestamp,
        }),
      upsert: async () => {},
      archive: async () => {},
      remove: async () => {},
    },
    workspaceRegistry,
    filesystem: { isDirectory: async () => true },
    scheduleService: asScheduleService(),
    checkoutDiffManager: asCheckoutDiffManager({
      subscribe: async () => ({
        initial: { cwd: root, files: [], error: null },
        unsubscribe: () => {},
      }),
      scheduleRefreshForCwd: () => {},
      onWorkspaceStateMayHaveChanged: () => {},
      invalidateForge: () => {},
      getMetrics: () => ({
        checkoutDiffTargetCount: 0,
        checkoutDiffSubscriptionCount: 0,
        checkoutDiffWatcherCount: 0,
        checkoutDiffFallbackRefreshTargetCount: 0,
      }),
      dispose: () => {},
    }),
    workspaceGitService: createNoopWorkspaceGitService(),
    workspaceAutoName: new WorkspaceAutoName({
      agentManager: manager,
      workspaceRegistry,
      workspaceGitService: createNoopWorkspaceGitService(),
      providerSnapshotManager: providers.manager,
      readDaemonConfig: () => ({ metadataGeneration: { providers: [] } }),
      gitMutation: { notifyGitMutation: async () => {} },
      emitWorkspaceUpdateForCwd: async () => {},
      emitWorkspaceUpdateForWorkspaceId: async () => {},
      logger: asSessionLogger(logger),
    }),
    daemonConfigStore: asDaemonConfigStore({
      get: () => ({ mcp: { injectIntoAgents: false }, providers: {} }),
      onChange: () => () => {},
    }),
    mcpBaseUrl: null,
    stt: null,
    tts: null,
    providerSnapshotManager: providers.manager,
    terminalManager: null,
  });

  return {
    logger,
    storage,
    manager,
    session,
    claudeClient: {
      get createSessionCalls() {
        return claudeHarness.getCreateSessionCalls();
      },
    },
    codexClient: {
      get createSessionCalls() {
        return codexHarness.getCreateSessionCalls();
      },
    },
    emitted,
  };
}

type TimelineResponsePayload = Extract<
  SessionOutboundMessage,
  { type: "fetch_agent_timeline_response" }
>["payload"];

async function fetchTimelinePage(
  session: Session,
  emitted: SessionOutboundMessage[],
  requestId: string,
  params: {
    direction: "tail" | "before" | "after";
    cursor?: { epoch: string; seq: number };
    limit?: number;
    wholeTurns?: boolean;
    includeAgent?: boolean;
  },
): Promise<TimelineResponsePayload> {
  await session.handleMessage({
    type: "fetch_agent_timeline_request",
    requestId,
    agentId: AGENT_ID,
    direction: params.direction,
    cursor: params.cursor,
    limit: params.limit ?? 40,
    projection: "projected",
    wholeTurns: params.wholeTurns ?? true,
    includeAgent: params.includeAgent,
  });
  const response = filterByType(emitted, "fetch_agent_timeline_response").find(
    (msg) => msg.payload.requestId === requestId,
  );
  if (!response) {
    throw new Error(`Missing fetch_agent_timeline_response for ${requestId}`);
  }
  return response.payload;
}

async function paginateBackToSeqOne(
  session: Session,
  emitted: SessionOutboundMessage[],
  initialPage: TimelineResponsePayload,
  expectedEpoch: string,
  requestPrefix: string,
) {
  const seenSeqs = new Set<number>(initialPage.entries.map((entry) => entry.seqEnd));
  const collectedEntries = [...initialPage.entries];
  let page = initialPage;
  let pageNum = 1;
  while (page.hasOlder) {
    pageNum += 1;
    const prevStartSeq = page.startCursor!.seq;
    const nextPage = await fetchTimelinePage(session, emitted, `${requestPrefix}-${pageNum}`, {
      direction: "before",
      cursor: { epoch: expectedEpoch, seq: prevStartSeq },
      limit: 40,
      wholeTurns: true,
      includeAgent: false,
    });
    expect(nextPage.error).toBeNull();
    expect(nextPage.reset).toBe(false);
    expect(nextPage.staleCursor).toBe(false);
    expect(nextPage.gap).toBe(false);
    expect(nextPage.epoch).toBe(expectedEpoch);
    expect(nextPage.endCursor?.seq).toBe(prevStartSeq - 1);
    for (const entry of nextPage.entries) {
      expect(seenSeqs.has(entry.seqEnd)).toBe(false);
      seenSeqs.add(entry.seqEnd);
    }
    collectedEntries.unshift(...nextPage.entries);
    page = nextPage;
  }
  return { finalPage: page, collectedEntries, seenSeqs };
}

describe("switched handle-less history end-to-end pagination and wake continuity", () => {
  test("1. cold passive mount + concurrent panel RPC storm (incl. Cmd+F search B1 & checklist.get B4) + full scroll-up to seq 1", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "switched-hist-e2e-1-"));
    const { storage, manager, session, claudeClient, emitted } = createHarness(root);
    try {
      const { storedTasks } = await createMultiSwitchHandlelessFixture(storage, root);

      // Fire ALL mount and read-only RPCs concurrently — none should wake the unloaded agent.
      await Promise.all([
        session.handleMessage({
          type: "agent.timeline.set_subscription.request",
          requestId: "req-sub",
          agentIds: [AGENT_ID],
        }),
        session.handleMessage({
          type: "fetch_agent_timeline_request",
          requestId: "req-tail",
          agentId: AGENT_ID,
          direction: "tail",
          limit: 40,
          projection: "projected",
          wholeTurns: true,
        }),
        session.handleMessage({
          type: "fetch_agent_request",
          requestId: "req-agent",
          agentId: AGENT_ID,
        }),
        session.handleMessage({
          type: "agent.timeline.list_prompts.request",
          requestId: "req-prompts",
          agentId: AGENT_ID,
        }),
        session.handleMessage({
          type: "list_commands_request",
          requestId: "req-commands",
          agentId: AGENT_ID,
        }),
        session.handleMessage({
          type: "agent.goal.get.request",
          requestId: "req-goal",
          agentId: AGENT_ID,
        }),
        session.handleMessage({
          type: "agent.provider_subagents.list.request",
          requestId: "req-subagents",
          parentAgentId: AGENT_ID,
        }),
        session.handleMessage({
          type: "agent.queue.read.request",
          requestId: "req-queue",
          agentId: AGENT_ID,
        }),
        session.handleMessage({
          type: "agent.checklist.get.request",
          requestId: "req-checklist",
          agentId: AGENT_ID,
        }),
        session.handleMessage({
          type: "agent.timeline.search.request",
          requestId: "req-search",
          agentId: AGENT_ID,
          query: "needle-segment",
        }),
      ]);

      // Zero unwanted wakes or CLI spawns (verifies B1 & B4 directly).
      expect(claudeClient.createSessionCalls).toBe(0);
      expect(manager.getAgent(AGENT_ID)).toBeNull();

      // Stored disk timestamps untouched.
      const onDisk = await storage.get(AGENT_ID);
      expect(onDisk).not.toBeNull();
      expect(onDisk!.createdAt).toBe(CREATED_AT);
      expect(onDisk!.updatedAt).toBe(UPDATED_AT);

      const tail = filterByType(emitted, "fetch_agent_timeline_response").find(
        (m) => m.payload.requestId === "req-tail",
      )!.payload;
      expect(tail.error).toBeNull();
      expect(tail.reset).toBe(false);
      expect(tail.hasOlder).toBe(true);
      expect(tail.endCursor!.seq).toBe(2322);
      const passiveEpoch = tail.epoch;
      expect(passiveEpoch).toBeTruthy();

      // Prompts index shares exact passive epoch and includes all 104 prompts (101 + 3).
      const prompts = filterByType(emitted, "agent.timeline.list_prompts.response").find(
        (m) => m.payload.requestId === "req-prompts",
      )!.payload;
      expect(prompts.error).toBeNull();
      expect(prompts.epoch).toBe(passiveEpoch);
      expect(prompts.prompts).toHaveLength(104);

      // Bug B1: Cmd+F search works passively, shares exact passive epoch, hits both segments.
      const search = filterByType(emitted, "agent.timeline.search.response").find(
        (m) => m.payload.requestId === "req-search",
      )!.payload;
      expect(search.error).toBeNull();
      expect(search.epoch).toBe(passiveEpoch);
      expect(search.locations.length).toBe(4);
      expect(search.locations.some((loc) => loc.seq < 2227)).toBe(true);
      expect(search.locations.some((loc) => loc.seq > 2227)).toBe(true);

      // Bug B4: Checklist read returns stored tasks passively without waking.
      const checklist = filterByType(emitted, "agent.checklist.get.response").find(
        (m) => m.payload.requestId === "req-checklist",
      )!.payload;
      expect(checklist.error).toBeNull();
      expect(checklist.tasks).toEqual(storedTasks);

      // Full backward scroll pagination from tail all the way to seq 1.
      const { finalPage, collectedEntries, seenSeqs } = await paginateBackToSeqOne(
        session,
        emitted,
        tail,
        passiveEpoch,
        "req-before",
      );

      expect(finalPage.startCursor!.seq).toBe(1);
      expect(finalPage.hasOlder).toBe(false);
      expect(collectedEntries).toHaveLength(2322);
      expect(seenSeqs.size).toBe(2322);
      expect(claudeClient.createSessionCalls).toBe(0);

      // Both profile_switch markers intact and seq 2068 & 2071 remain distinct tool_calls.
      const switchIds = collectedEntries
        .filter((e) => e.item.type === "profile_switch")
        .map((e) => (e.item.type === "profile_switch" ? e.item.switchId : ""));
      expect(switchIds).toEqual([SWITCH_0_ID, SWITCH_1_ID, SWITCH_2_ID]);

      const entry2068 = collectedEntries.find((e) => e.seqEnd === 2068)!;
      const entry2071 = collectedEntries.find((e) => e.seqEnd === 2071)!;
      expect(entry2068.item.type).toBe("tool_call");
      expect(entry2071.item.type).toBe("tool_call");
      expect(entry2068.turnId).toBe("foreground-turn-47");
      expect(entry2071.turnId).toBe("foreground-turn-48");
    } finally {
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("2. passive open + partial scroll-up -> live wake -> continue scrolling to seq 1 with E_live === E_hash (B3) and exact turnId row parity (B2)", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "switched-hist-e2e-2-"));
    const { logger, storage, manager, session, claudeClient, emitted } = createHarness(root);
    try {
      await createMultiSwitchHandlelessFixture(storage, root);

      // Open passively and scroll 3 older pages.
      const tail = await fetchTimelinePage(session, emitted, "p-tail", {
        direction: "tail",
        limit: 40,
        wholeTurns: true,
      });
      const passiveEpoch = tail.epoch;
      const seenSeqs = new Set<number>(tail.entries.map((e) => e.seqEnd));
      const collected = [...tail.entries];

      let cursorPage = tail;
      for (let i = 1; i <= 3; i += 1) {
        const nextPage = await fetchTimelinePage(session, emitted, `p-before-${i}`, {
          direction: "before",
          cursor: { epoch: passiveEpoch, seq: cursorPage.startCursor!.seq },
          limit: 40,
          wholeTurns: true,
          includeAgent: false,
        });
        expect(nextPage.reset).toBe(false);
        expect(nextPage.epoch).toBe(passiveEpoch);
        for (const entry of nextPage.entries) {
          expect(seenSeqs.has(entry.seqEnd)).toBe(false);
          seenSeqs.add(entry.seqEnd);
        }
        collected.unshift(...nextPage.entries);
        cursorPage = nextPage;
      }
      expect(claudeClient.createSessionCalls).toBe(0);

      // Live wake via ensureAgentLoaded (same path as send_agent_message / interactive wake).
      const liveAgent = await ensureAgentLoaded(AGENT_ID, {
        agentManager: manager,
        agentStorage: storage,
        logger,
      });
      expect(liveAgent).not.toBeNull();
      expect(claudeClient.createSessionCalls).toBe(1);

      // Restored metadata preserved cleanly.
      expect(liveAgent?.createdAt.toISOString()).toBe(CREATED_AT);
      expect(liveAgent?.updatedAt.toISOString()).toBe(UPDATED_AT);
      expect(liveAgent?.labels).toEqual({ role: "coordinator", "handoff-from": "parent-thread" });
      expect(liveAgent?.owner).toEqual({ kind: "owner" });
      expect(liveAgent?.profileSwitches).toHaveLength(3);

      // Bug B3: Live epoch seamlessly matches passive hash epoch (zero epoch schism).
      const liveTailProbe = manager.fetchTimeline(AGENT_ID, { direction: "tail", limit: 1 });
      expect(liveTailProbe.epoch).toBe(passiveEpoch);

      // Bug B2: Live hydrated timeline has exact 2,322 rows with turnIds preserved (no cross-turn tool collapse).
      const liveRows = await manager.getTimelineRows(AGENT_ID);
      expect(liveRows).toHaveLength(2322);
      const row2068 = liveRows.find((r) => r.seq === 2068);
      const row2071 = liveRows.find((r) => r.seq === 2071);
      expect(row2068?.item.type).toBe("tool_call");
      expect(row2071?.item.type).toBe("tool_call");
      expect(row2068?.turnId).toBe("foreground-turn-47");
      expect(row2071?.turnId).toBe("foreground-turn-48");

      // Continue scrolling backward using the passive E_hash cursor all the way to seq 1 with ZERO resets!
      let pageNum = 4;
      while (cursorPage.hasOlder) {
        const prevStartSeq = cursorPage.startCursor!.seq;
        const nextPage = await fetchTimelinePage(session, emitted, `p-before-live-${pageNum}`, {
          direction: "before",
          cursor: { epoch: passiveEpoch, seq: prevStartSeq },
          limit: 40,
          wholeTurns: true,
          includeAgent: false,
        });
        expect(nextPage.error).toBeNull();
        expect(nextPage.reset).toBe(false);
        expect(nextPage.staleCursor).toBe(false);
        expect(nextPage.gap).toBe(false);
        expect(nextPage.epoch).toBe(passiveEpoch);
        expect(nextPage.endCursor?.seq).toBe(prevStartSeq - 1);
        for (const entry of nextPage.entries) {
          expect(seenSeqs.has(entry.seqEnd)).toBe(false);
          seenSeqs.add(entry.seqEnd);
        }
        collected.unshift(...nextPage.entries);
        cursorPage = nextPage;
        pageNum += 1;
      }

      expect(cursorPage.startCursor?.seq).toBe(1);
      expect(collected).toHaveLength(2322);
      expect(seenSeqs.size).toBe(2322);

      // Also verify forceHydrate (explicit refresh) preserves turnId & all 2,322 rows (B2).
      await manager.hydrateTimelineFromProvider(AGENT_ID, { force: true });
      const forcedRows = await manager.getTimelineRows(AGENT_ID);
      expect(forcedRows).toHaveLength(2322);
      expect(forcedRows.find((r) => r.seq === 2068)?.turnId).toBe("foreground-turn-47");
      expect(forcedRows.find((r) => r.seq === 2071)?.turnId).toBe("foreground-turn-48");
    } finally {
      await manager.closeAgent(AGENT_ID).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("3. live -> idle-session-release (closeAgent) -> passive reopen + full scroll-up -> second wake + scroll-up", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "switched-hist-e2e-3-"));
    const { logger, storage, manager, session, claudeClient, emitted } = createHarness(root);
    try {
      await createMultiSwitchHandlelessFixture(storage, root);

      await ensureAgentLoaded(AGENT_ID, {
        agentManager: manager,
        agentStorage: storage,
        logger,
      });
      expect(claudeClient.createSessionCalls).toBe(1);
      expect(await manager.getTimelineRows(AGENT_ID)).toHaveLength(2322);
      const firstLiveEpoch = manager.fetchTimeline(AGENT_ID, { direction: "tail", limit: 1 }).epoch;

      // Idle release closes the live session while keeping completeRetainedTimelines intact.
      await manager.closeAgent(AGENT_ID);
      expect(manager.getAgent(AGENT_ID)).toBeNull();
      expect(manager.hasCompleteRetainedTimeline(AGENT_ID)).toBe(true);

      // Passive reopen + full scroll-up from retained timeline: 0 new CLI spawns, same epoch.
      const tail = await fetchTimelinePage(session, emitted, "closed-tail", {
        direction: "tail",
        limit: 100,
        wholeTurns: true,
      });
      expect(tail.epoch).toBe(firstLiveEpoch);
      expect(tail.reset).toBe(false);
      expect(claudeClient.createSessionCalls).toBe(1);

      const seen = new Set<number>(tail.entries.map((e) => e.seqEnd));
      let page = tail;
      let n = 0;
      while (page.hasOlder) {
        n += 1;
        const nextPage = await fetchTimelinePage(session, emitted, `closed-before-${n}`, {
          direction: "before",
          cursor: { epoch: firstLiveEpoch, seq: page.startCursor!.seq },
          limit: 100,
          wholeTurns: true,
          includeAgent: false,
        });
        expect(nextPage.reset).toBe(false);
        expect(nextPage.epoch).toBe(firstLiveEpoch);
        for (const e of nextPage.entries) seen.add(e.seqEnd);
        page = nextPage;
      }
      expect(seen.size).toBe(2322);
      expect(claudeClient.createSessionCalls).toBe(1);

      // Second wake reuses retained timeline without changing epoch or duplicating rows.
      const readSpy = vi.spyOn(storage.switchHistory, "read");
      await ensureAgentLoaded(AGENT_ID, {
        agentManager: manager,
        agentStorage: storage,
        logger,
      });
      expect(claudeClient.createSessionCalls).toBe(2);
      expect(readSpy).not.toHaveBeenCalled();
      expect(manager.fetchTimeline(AGENT_ID, { direction: "tail", limit: 1 }).epoch).toBe(
        firstLiveEpoch,
      );
      expect(await manager.getTimelineRows(AGENT_ID)).toHaveLength(2322);

      const postSecondWake = await fetchTimelinePage(session, emitted, "second-wake-before", {
        direction: "before",
        cursor: { epoch: firstLiveEpoch, seq: tail.startCursor!.seq },
        limit: 40,
        wholeTurns: true,
        includeAgent: false,
      });
      expect(postSecondWake.reset).toBe(false);
      expect(postSecondWake.epoch).toBe(firstLiveEpoch);
    } finally {
      await manager.closeAgent(AGENT_ID).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("4. failed hydration -> close -> reopen recovery does not poison completeRetainedTimelines", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "switched-hist-e2e-4-"));
    const { logger, storage, manager, session, emitted } = createHarness(root);
    try {
      await createMultiSwitchHandlelessFixture(storage, root);

      const originalRead = storage.switchHistory.read.bind(storage.switchHistory);
      const readSpy = vi
        .spyOn(storage.switchHistory, "read")
        .mockRejectedValueOnce(new Error("transient segment read error"));

      await expect(
        ensureAgentLoaded(AGENT_ID, {
          agentManager: manager,
          agentStorage: storage,
          logger,
        }),
      ).rejects.toThrow("transient segment read error");

      await manager.closeAgent(AGENT_ID);
      expect(manager.hasCompleteRetainedTimeline(AGENT_ID)).toBe(false);

      readSpy.mockImplementation(originalRead);

      // Passive read recovers full 2,322-backed timeline from disk instead of empty retained store.
      const tail = await fetchTimelinePage(session, emitted, "recovery-tail", {
        direction: "tail",
        limit: 40,
        wholeTurns: true,
      });
      expect(tail.error).toBeNull();
      expect(tail.endCursor?.seq).toBe(2322);
      expect(tail.hasOlder).toBe(true);

      // Subsequent wake cleanly hydrates all 2,322 rows with matching epoch.
      await ensureAgentLoaded(AGENT_ID, {
        agentManager: manager,
        agentStorage: storage,
        logger,
      });
      expect(await manager.getTimelineRows(AGENT_ID)).toHaveLength(2322);
      expect(manager.fetchTimeline(AGENT_ID, { direction: "tail", limit: 1 }).epoch).toBe(
        tail.epoch,
      );
    } finally {
      await manager.closeAgent(AGENT_ID).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("5. concurrent wake + timeline fetch / list_prompts / search race awaits hydration without returning 0-row snapshot", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "switched-hist-e2e-5-"));
    const { logger, storage, manager, session, emitted } = createHarness(root);
    try {
      await createMultiSwitchHandlelessFixture(storage, root);

      let markReadEntered!: () => void;
      const readEntered = new Promise<void>((resolve) => {
        markReadEntered = resolve;
      });
      let releaseRead!: () => void;
      const readGate = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });

      const originalRead = storage.switchHistory.read.bind(storage.switchHistory);
      vi.spyOn(storage.switchHistory, "read").mockImplementation(async (...args) => {
        expect(manager.getAgent(AGENT_ID)).not.toBeNull();
        expect(manager.needsTimelineHydration(AGENT_ID)).toBe(true);
        markReadEntered();
        await readGate;
        return originalRead(...args);
      });

      const wakePromise = ensureAgentLoaded(AGENT_ID, {
        agentManager: manager,
        agentStorage: storage,
        logger,
      });

      // Deterministic barrier: agent is live in AgentManager and actively hydrating.
      await readEntered;
      expect(manager.getAgent(AGENT_ID)).not.toBeNull();
      expect(manager.needsTimelineHydration(AGENT_ID)).toBe(true);

      const tailPromise = fetchTimelinePage(session, emitted, "race-tail", {
        direction: "tail",
        limit: 40,
        wholeTurns: true,
      });
      const promptsPromise = session.handleMessage({
        type: "agent.timeline.list_prompts.request",
        requestId: "race-prompts",
        agentId: AGENT_ID,
      });
      const searchPromise = session.handleMessage({
        type: "agent.timeline.search.request",
        requestId: "race-search",
        agentId: AGENT_ID,
        query: "needle-segment",
      });

      // Let all three concurrent RPCs enter resolveControlTimeline while hydration is blocked.
      await Promise.resolve();
      await Promise.resolve();
      expect(filterByType(emitted, "fetch_agent_timeline_response")).toHaveLength(0);
      expect(filterByType(emitted, "agent.timeline.list_prompts.response")).toHaveLength(0);
      expect(filterByType(emitted, "agent.timeline.search.response")).toHaveLength(0);

      releaseRead();
      const [tail] = await Promise.all([tailPromise, promptsPromise, searchPromise, wakePromise]);

      expect(tail.error).toBeNull();
      expect(tail.entries.length).toBeGreaterThan(0);
      expect(tail.endCursor?.seq).toBe(2322);

      const prompts = filterByType(emitted, "agent.timeline.list_prompts.response").find(
        (m) => m.payload.requestId === "race-prompts",
      )?.payload;
      expect(prompts?.error).toBeNull();
      expect(prompts?.prompts).toHaveLength(104);
      expect(prompts?.epoch).toBe(tail.epoch);

      const search = filterByType(emitted, "agent.timeline.search.response").find(
        (m) => m.payload.requestId === "race-search",
      )?.payload;
      expect(search?.error).toBeNull();
      expect(search?.locations).toHaveLength(4);
      expect(search?.epoch).toBe(tail.epoch);
    } finally {
      await manager.closeAgent(AGENT_ID).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("6. Bug B1 isolated: Cmd+F search on unloaded thread reads saved history passively with matching E_hash epoch", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "switched-hist-e2e-b1-"));
    const { storage, manager, session, claudeClient, emitted } = createHarness(root);
    try {
      await createMultiSwitchHandlelessFixture(storage, root);
      const tail = await fetchTimelinePage(session, emitted, "b1-tail", {
        direction: "tail",
        limit: 40,
        wholeTurns: true,
      });
      expect(claudeClient.createSessionCalls).toBe(0);

      await session.handleMessage({
        type: "agent.timeline.search.request",
        requestId: "b1-search",
        agentId: AGENT_ID,
        query: "needle-segment",
      });

      expect(claudeClient.createSessionCalls).toBe(0);
      expect(manager.getAgent(AGENT_ID)).toBeNull();
      const search = filterByType(emitted, "agent.timeline.search.response").find(
        (m) => m.payload.requestId === "b1-search",
      )?.payload;
      expect(search?.error).toBeNull();
      expect(search?.epoch).toBe(tail.epoch);
      expect(search?.locations).toHaveLength(4);
    } finally {
      await manager.closeAgent(AGENT_ID).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("7. Bug B4 isolated: checklist.get on unloaded thread returns stored tasks passively and preserves not-found error", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "switched-hist-e2e-b4-"));
    const { storage, manager, session, claudeClient, emitted } = createHarness(root);
    try {
      const { storedTasks } = await createMultiSwitchHandlelessFixture(storage, root);

      await session.handleMessage({
        type: "agent.checklist.get.request",
        requestId: "b4-get",
        agentId: AGENT_ID,
      });

      expect(claudeClient.createSessionCalls).toBe(0);
      expect(manager.getAgent(AGENT_ID)).toBeNull();
      const response = filterByType(emitted, "agent.checklist.get.response").find(
        (m) => m.payload.requestId === "b4-get",
      )?.payload;
      expect(response?.error).toBeNull();
      expect(response?.tasks).toEqual(storedTasks);

      // Missing agent still fails cleanly with not-found error.
      await session.handleMessage({
        type: "agent.checklist.get.request",
        requestId: "b4-missing",
        agentId: "00000000-0000-4000-8000-000000009999",
      });
      const missing = filterByType(emitted, "agent.checklist.get.response").find(
        (m) => m.payload.requestId === "b4-missing",
      )?.payload;
      expect(missing?.tasks).toBeNull();
      expect(missing?.error).toMatch(/not found/i);
    } finally {
      await manager.closeAgent(AGENT_ID).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("8. empty restored handle-less thread preserves a unique live epoch instead of constant sha256('')", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "switched-hist-e2e-empty-"));
    const { logger, storage, manager } = createHarness(root);
    const emptyAgentId = "00000000-0000-4000-8000-00000000e000";
    const emptySha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    try {
      await storage.upsert({
        id: emptyAgentId,
        provider: "claude",
        cwd: root,
        workspaceId: WORKSPACE_ID,
        createdAt: CREATED_AT,
        updatedAt: UPDATED_AT,
        lastActivityAt: UPDATED_AT,
        lastUserMessageAt: null,
        title: "Empty Restored Thread",
        labels: {},
        owner: { kind: "owner" },
        lastStatus: "closed",
        lastModeId: "bypassPermissions",
        config: {
          provider: "claude",
          cwd: root,
          model: "haiku",
          modeId: "bypassPermissions",
        },
        runtimeInfo: {
          provider: "claude",
          sessionId: null,
          model: "haiku",
          modeId: "bypassPermissions",
        },
        features: [],
        persistence: null,
        archivedAt: null,
      });
      await storage.flush();

      await ensureAgentLoaded(emptyAgentId, {
        agentManager: manager,
        agentStorage: storage,
        logger,
      });
      const firstEpoch = manager.fetchTimeline(emptyAgentId, { direction: "tail", limit: 1 }).epoch;
      expect(firstEpoch).toBeTruthy();
      expect(firstEpoch).not.toBe(emptySha256);

      // A separate fresh manager (simulating daemon restart) must also mint a distinct live epoch.
      const { logger: logger2, manager: manager2 } = createHarness(root);
      await ensureAgentLoaded(emptyAgentId, {
        agentManager: manager2,
        agentStorage: storage,
        logger: logger2,
      });
      const secondEpoch = manager2.fetchTimeline(emptyAgentId, {
        direction: "tail",
        limit: 1,
      }).epoch;
      expect(secondEpoch).not.toBe(emptySha256);
      expect(secondEpoch).not.toBe(firstEpoch);
      await manager2.closeAgent(emptyAgentId).catch(() => undefined);
      await manager2.flush().catch(() => undefined);
    } finally {
      await manager.closeAgent(emptyAgentId).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });
});
