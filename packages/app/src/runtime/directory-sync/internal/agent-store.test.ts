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

  // On a cold start every agent in the store came from the replica
  // cache, whose turns can be days old; the first read is a snapshot read and paints its pages.
  it("a painted page settles the turn of an agent that only the cache knew", () => {
    const serverId = "agent-store-cached-turn";
    useSessionStore.getState().initializeSession(serverId, null);
    const projection = new AgentStoreProjection(serverId);
    // The app last saw this agent running and cached it so.
    const cached = projection.replaceFetched([runningEntry()]).get("agent")!;
    useSessionStore.getState().setAgents(serverId, new Map());
    projection.commitCached(new Map([["agent", cached]]));

    // The agent finished long ago; the first page of the cold start's read says so.
    const finished = runningEntry();
    finished.agent = {
      ...finished.agent,
      status: "idle",
      activeTurn: null,
      updatedAt: "2026-07-17T05:00:00.000Z",
    };
    projection.upsertFetched([finished]);

    // The sidebar shows a thread running exactly while its turn is open.
    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.turn.phase).toBe(
      "idle",
    );
  });

  it("a painted page shows a turn that started after the cache was written", () => {
    const serverId = "agent-store-cached-idle";
    useSessionStore.getState().initializeSession(serverId, null);
    const projection = new AgentStoreProjection(serverId);
    const idle = runningEntry();
    idle.agent = { ...idle.agent, status: "idle", activeTurn: null };
    const cached = projection.replaceFetched([idle]).get("agent")!;
    useSessionStore.getState().setAgents(serverId, new Map());
    projection.commitCached(new Map([["agent", cached]]));

    const running = runningEntry();
    running.agent = {
      ...running.agent,
      activeTurn: { turnId: "turn-2", startedAt: "2026-07-17T05:00:00.000Z" },
      updatedAt: "2026-07-17T05:00:01.000Z",
    };
    projection.upsertFetched([running]);

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.turn.phase).toBe(
      "open",
    );
  });
  // A turn the stream opened before this read began (before a disconnect or daemon restart, or
  // before a failed read) is no newer than the read's pages, so a page settles it.
  it("a painted page settles a turn the stream opened before the read began", () => {
    const serverId = "agent-store-stream-before-read";
    useSessionStore.getState().initializeSession(serverId, null);
    const projection = new AgentStoreProjection(serverId);
    const idle = runningEntry();
    idle.agent = { ...idle.agent, status: "idle", activeTurn: null };
    projection.replaceFetched([idle]);
    // The open chat's stream opens turn-2; then the connection drops and the turn ends offline.
    projection.applyTurn("agent", {
      type: "stream_open",
      turn: { turnId: "turn-2", startedAt: new Date("2026-07-17T00:02:00.000Z") },
    });

    // The next read (a snapshot read after a daemon restart) paints a page projected after it.
    projection.beginRead();
    const finished = runningEntry();
    finished.agent = {
      ...finished.agent,
      status: "idle",
      activeTurn: null,
      updatedAt: "2026-07-17T05:00:00.000Z",
    };
    projection.upsertFetched([finished]);

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.turn.phase).toBe(
      "idle",
    );
  });
});
