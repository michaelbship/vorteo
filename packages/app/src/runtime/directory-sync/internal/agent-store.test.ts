import { describe, expect, it } from "vitest";
import type { FetchAgentsEntry } from "@getpaseo/client/internal/daemon-client";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { useSessionStore } from "@/stores/session-store";
import { AgentStoreProjection } from "./agent-store";

function runningEntry(): FetchAgentsEntry {
  const agent: AgentSnapshotPayload = {
    id: "agent",
    provider: "codex",
    cwd: "/repo",
    model: null,
    createdAt: "2026-07-17T00:00:00.000Z",
    updatedAt: "2026-07-17T00:01:00.000Z",
    lastUserMessageAt: null,
    status: "running",
    activeTurn: { turnId: "turn-1", startedAt: "2026-07-17T00:00:30.000Z" },
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "agent",
    labels: {},
  };
  return {
    agent,
    project: {
      projectKey: "/repo",
      projectName: "repo",
      checkout: {
        cwd: "/repo",
        isGit: false,
        currentBranch: null,
        remoteUrl: null,
        worktreeRoot: null,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
    },
  };
}

describe("AgentStoreProjection", () => {
  it("a painted page never reopens a turn the timeline stream closed after its projection", () => {
    const serverId = "agent-store-painted-turn";
    useSessionStore.getState().initializeSession(serverId, null);
    const projection = new AgentStoreProjection(serverId);
    projection.replaceFetched([runningEntry()]);
    projection.applyTurn("agent", { type: "stream_close", turnId: "turn-1" });

    // A page projected while the turn was still open arrives before the agent's update does.
    projection.upsertFetched([runningEntry()]);

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.turn.phase).toBe(
      "idle",
    );
  });
});
