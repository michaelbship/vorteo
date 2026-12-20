import { describe, expect, it } from "vitest";
import type { Agent, SessionState } from "@/stores/session-store";
import {
  selectSnapshotWorkspaceProviderSubagentCount,
  shouldFetchLegacyWorkspaceProviderSubagents,
} from "./workspace-count";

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

describe("workspace provider subagent count snapshot capability gating", () => {
  it("sums activeProviderSubagentCount from session.agents and disables legacy per-agent RPCs when agentSnapshotBadgeCounts is advertised", () => {
    const session = makeSession(
      [
        makeAgent({ id: "p1", workspaceId: "ws-1", activeProviderSubagentCount: 2 }),
        makeAgent({ id: "p2", workspaceId: "ws-1", activeProviderSubagentCount: 1 }),
        makeAgent({ id: "p3", workspaceId: "ws-2", activeProviderSubagentCount: 5 }),
      ],
      { providerSubagents: true, agentSnapshotBadgeCounts: true },
    );

    expect(selectSnapshotWorkspaceProviderSubagentCount(session, ["p1", "p2"])).toBe(3);
    expect(selectSnapshotWorkspaceProviderSubagentCount(session, ["p3"])).toBe(5);
    expect(shouldFetchLegacyWorkspaceProviderSubagents(session)).toBe(false);
  });

  it("retains legacy per-agent refreshProviderSubagents fallback for older daemons without agentSnapshotBadgeCounts", () => {
    const session = makeSession([makeAgent({ id: "p1", workspaceId: "ws-1" })], {
      providerSubagents: true,
    });

    expect(selectSnapshotWorkspaceProviderSubagentCount(session, ["p1"])).toBe(0);
    expect(shouldFetchLegacyWorkspaceProviderSubagents(session)).toBe(true);
  });
});
