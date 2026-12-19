import { describe, expect, it } from "vitest";
import type { Agent, SessionState } from "@/stores/session-store";
import { normalizeAgentSnapshot, projectAgentSnapshot } from "@/utils/agent-snapshots";
import {
  selectLegacyWorkspaceQueueAgentIds,
  selectSnapshotWorkspaceQueueCount,
} from "./workspace-queue-count";

function makeAgent(overrides: Partial<Agent> & { id: string; workspaceId: string }): Agent {
  const now = new Date("2026-12-15T10:00:00.000Z");
  return {
    serverId: "srv-1",
    provider: "claude",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: now,
    updatedAt: now,
    lastUserMessageAt: null,
    lastActivityAt: now,
    capabilities: {
      supportsStreaming: false,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
      supportsRewindConversation: false,
      supportsRewindFiles: false,
      supportsRewindBoth: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    ...overrides,
  };
}

function makeSession(
  agents: Agent[],
  features: NonNullable<SessionState["serverInfo"]>["features"],
): SessionState {
  return {
    agents: new Map(agents.map((agent) => [agent.id, agent])),
    serverInfo: {
      type: "server_info",
      serverId: "srv-1",
      version: "26.12.1500",
      features,
    },
  } as unknown as SessionState;
}

describe("workspace queue count snapshot capability gating", () => {
  it("computes counts directly from session.agents with 0 legacy RPC targets when agentSnapshotBadgeCounts is advertised", () => {
    const session = makeSession(
      [
        makeAgent({ id: "a1", workspaceId: "ws-1", queuedMessageCount: 2 }),
        makeAgent({ id: "a2", workspaceId: "ws-1", queuedMessageCount: 3 }),
        makeAgent({ id: "a3", workspaceId: "ws-2", queuedMessageCount: 4 }),
      ],
      { durableMessageQueue: true, agentSnapshotBadgeCounts: true },
    );

    expect(selectSnapshotWorkspaceQueueCount(session, "ws-1")).toBe(5);
    expect(selectSnapshotWorkspaceQueueCount(session, "ws-2")).toBe(4);
    expect(selectLegacyWorkspaceQueueAgentIds(session, "ws-1")).toEqual([]);
    expect(selectLegacyWorkspaceQueueAgentIds(session, "ws-2")).toEqual([]);
  });

  it("keeps legacy per-agent RPC fallback intact when talking to an older daemon without agentSnapshotBadgeCounts", () => {
    const session = makeSession(
      [makeAgent({ id: "a1", workspaceId: "ws-1" }), makeAgent({ id: "a2", workspaceId: "ws-1" })],
      { durableMessageQueue: true },
    );

    expect(selectSnapshotWorkspaceQueueCount(session, "ws-1")).toBe(0);
    expect(selectLegacyWorkspaceQueueAgentIds(session, "ws-1")).toEqual(["a1", "a2"]);
  });

  it("round-trips queuedMessageCount and activeProviderSubagentCount through agent snapshot normalization", () => {
    const normalized = normalizeAgentSnapshot(
      {
        id: "a1",
        provider: "claude",
        cwd: "/repo",
        workspaceId: "ws-1",
        model: null,
        createdAt: "2026-12-15T10:00:00.000Z",
        updatedAt: "2026-12-15T10:00:00.000Z",
        lastUserMessageAt: null,
        status: "idle",
        capabilities: {
          supportsStreaming: false,
          supportsSessionPersistence: false,
          supportsDynamicModes: false,
          supportsMcpServers: false,
          supportsReasoningStream: false,
          supportsToolInvocations: false,
          supportsRewindConversation: false,
          supportsRewindFiles: false,
          supportsRewindBoth: false,
        },
        currentModeId: null,
        availableModes: [],
        pendingPermissions: [],
        persistence: null,
        title: null,
        labels: {},
        queuedMessageCount: 2,
        activeProviderSubagentCount: 1,
      },
      "srv-1",
    );

    expect(normalized.queuedMessageCount).toBe(2);
    expect(normalized.activeProviderSubagentCount).toBe(1);
    const projected = projectAgentSnapshot(normalized);
    expect(projected.queuedMessageCount).toBe(2);
    expect(projected.activeProviderSubagentCount).toBe(1);
  });
});
