import { describe, expect, it } from "vitest";
import type { DaemonClient, FetchAgentsEntry } from "@getpaseo/client/internal/daemon-client";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import {
  selectAgentTimelineState,
  selectAgentTurnPresentation,
  useSessionStore,
} from "@/stores/session-store";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import type { DirectoryReplicaMutation } from "@/runtime/replica-cache";
import { AgentDirectoryReplica } from "./agent-replica";

function payload(title: string): AgentSnapshotPayload {
  return {
    id: "agent",
    provider: "codex",
    cwd: "/repo",
    model: null,
    createdAt: "2026-07-17T00:00:00.000Z",
    updatedAt: "2026-07-17T00:01:00.000Z",
    lastUserMessageAt: null,
    status: "idle",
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
    title,
    labels: {},
  };
}

function entry(agent: AgentSnapshotPayload): FetchAgentsEntry {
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

describe("AgentDirectoryReplica", () => {
  it.each(["delta", "snapshot"] as const)(
    "does not erase freshly fetched history when the active directory removes it by %s",
    (removal) => {
      const serverId = `agent-replica-history-${removal}`;
      const store = useSessionStore.getState();
      store.initializeSession(serverId, null);
      const replica = new AgentDirectoryReplica(
        serverId,
        () => undefined,
        () => undefined,
      );
      const archived = { ...payload("archived"), archivedAt: "2026-09-11T00:00:00.000Z" };
      replica.submitTimelineAgent(replica.captureTimeline("agent"), archived);
      store.applyAgentTimelineResponseState(serverId, "agent", {
        items: [
          {
            kind: "assistant_message",
            id: "reply",
            text: "server history",
            timestamp: new Date(),
            timelineCursor: { epoch: "e", seq: 1 },
          },
        ],
        head: [],
        range: { epoch: "e", startSeq: 1, endSeq: 1 },
        older: "none",
        newer: false,
        synchronized: true,
        acknowledgedClientMessageIds: [],
      });
      if (removal === "delta") replica.applyDelta({ kind: "remove", agentId: "agent" });
      else replica.commitSnapshot([], []);
      expect(selectAgentTimelineState(store.getSession(serverId), "agent")).toMatchObject({
        status: "synced",
        items: [{ text: "server history" }],
      });
      replica.remove("agent");
      expect(selectAgentTimelineState(store.getSession(serverId), "agent")).toMatchObject({
        status: "cold",
      });
      store.clearSession(serverId);
    },
  );

  it("does not let a late cache read replace newer live turn state", () => {
    const serverId = "agent-replica-late-cache";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    replica.commitSnapshot([entry(payload("live"))], []);
    replica.applyTurnLiveness("agent", {
      type: "stream_open",
      turn: { turnId: "turn-live", startedAt: null },
    });

    replica.commitCached(new Map([["agent", normalizeAgentSnapshot(payload("cached"), serverId)]]));

    expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").turnId).toBe(
      "turn-live",
    );
    store.clearSession(serverId);
  });

  it("accepts the requested agent from the authoritative timeline after a cache miss", () => {
    const serverId = "agent-replica-cache-miss";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );

    expect(replica.submitTimelineAgent(replica.captureTimeline("agent"), payload("network"))).toBe(
      true,
    );
    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.title).toBe(
      "network",
    );
    store.clearSession(serverId);
  });

  it("persists stream-only turn transitions through the agent owner", () => {
    const serverId = "agent-replica-stream-turn";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const commits: DirectoryReplicaMutation[][] = [];
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      (mutations) => commits.push([...mutations]),
    );
    replica.commitSnapshot([entry(payload("agent"))], []);
    commits.length = 0;

    replica.applyTurnLiveness("agent", {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt: new Date("2026-08-31T12:00:00.000Z") },
    });

    expect(commits).toEqual([
      [
        expect.objectContaining({
          kind: "agent",
          type: "upsert",
          id: "agent",
          value: expect.objectContaining({
            status: "idle",
            turn: {
              phase: "open",
              cancellationRequestId: null,
              turnId: "turn-1",
              startedAt: new Date("2026-08-31T12:00:00.000Z"),
            },
          }),
        }),
      ],
    ]);
    expect(selectAgentTurnPresentation(store.getSession(serverId), "agent").isActive).toBe(true);
    store.clearSession(serverId);
  });

  it("notifies the queue owner exactly once when a stream turn closes", () => {
    const serverId = "agent-replica-stream-stop";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const stopped: string[] = [];
    const replica = new AgentDirectoryReplica(
      serverId,
      (agentId) => stopped.push(agentId),
      () => undefined,
    );
    replica.commitSnapshot([entry(payload("agent"))], []);
    replica.applyTurnLiveness("agent", {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt: null },
    });

    replica.applyTurnLiveness("agent", { type: "stream_close", turnId: "turn-1" });
    replica.applyTurnLiveness("agent", { type: "stream_close", turnId: "turn-1" });

    expect(stopped).toEqual(["agent"]);
    store.clearSession(serverId);
  });

  it("preserves cancellation state when the same active turn is snapshotted", () => {
    const serverId = "agent-replica-cancellation-snapshot";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    replica.commitSnapshot(
      [
        entry({
          ...payload("running"),
          activeTurn: { turnId: "turn-1", startedAt: null },
        }),
      ],
      [],
    );
    replica.applyTurnLiveness("agent", { type: "cancellation_started", requestId: 7 });

    replica.applyDelta({
      kind: "upsert",
      agent: {
        ...payload("same running turn"),
        activeTurn: { turnId: "turn-1", startedAt: null },
      },
      project: entry(payload("project")).project,
    });

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.turn).toMatchObject({
      phase: "open",
      turnId: "turn-1",
      cancellationRequestId: 7,
    });

    replica.commitSnapshot(
      [
        entry({
          ...payload("same turn from refresh"),
          activeTurn: { turnId: "turn-1", startedAt: null },
        }),
      ],
      [],
    );
    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.turn).toMatchObject({
      phase: "open",
      turnId: "turn-1",
      cancellationRequestId: 7,
    });
    store.clearSession(serverId);
  });

  it("uses turn liveness for stopped transitions even when protocol status disagrees", () => {
    const serverId = "agent-replica-mismatched-status";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const stopped: string[] = [];
    const replica = new AgentDirectoryReplica(
      serverId,
      (agentId) => stopped.push(agentId),
      () => undefined,
    );
    replica.commitSnapshot(
      [
        entry({
          ...payload("open despite idle"),
          activeTurn: { turnId: "turn-1", startedAt: null },
        }),
      ],
      [],
    );

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")).toMatchObject({
      status: "idle",
      turn: { phase: "open", turnId: "turn-1" },
    });

    replica.applyDelta({
      kind: "upsert",
      agent: { ...payload("idle turn despite running"), status: "running", activeTurn: null },
      project: entry(payload("project")).project,
    });
    replica.applyDelta({
      kind: "upsert",
      agent: { ...payload("status-only update"), status: "idle", activeTurn: null },
      project: entry(payload("project")).project,
    });

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")).toMatchObject({
      status: "idle",
      turn: { phase: "idle" },
    });
    expect(stopped).toEqual(["agent"]);
    store.clearSession(serverId);
  });

  it("preserves an unchanged running agent's turn identity during catch-up", () => {
    const serverId = "agent-replica-catch-up";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    replica.commitSnapshot(
      [
        entry({
          ...payload("running"),
          status: "running",
          activeTurn: { turnId: "turn-1", startedAt: "2026-07-17T00:01:00.000Z" },
        }),
      ],
      [],
    );

    replica.commitChanges([], [], []);

    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.turn).toEqual({
      phase: "open",
      turnId: "turn-1",
      startedAt: new Date("2026-07-17T00:01:00.000Z"),
      cancellationRequestId: null,
    });
    store.clearSession(serverId);
  });

  it("keeps membership authoritative across remove, stale timeline, and re-add", () => {
    const serverId = "agent-replica";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    replica.commitSnapshot([entry(payload("directory"))], []);
    const directoryPlacement = useSessionStore
      .getState()
      .sessions[serverId]?.agents.get("agent")?.projectPlacement;
    expect(directoryPlacement).toBeDefined();
    const staleToken = replica.captureTimeline("agent");

    replica.remove("agent");
    expect(replica.submitTimelineAgent(staleToken, payload("stale"))).toBe(false);
    expect(useSessionStore.getState().sessions[serverId]?.agents.has("agent")).toBe(false);

    replica.applyDelta({
      kind: "upsert",
      agent: payload("re-added"),
      project: entry(payload("x")).project,
    });
    expect(replica.submitTimelineAgent(staleToken, payload("still stale"))).toBe(false);
    const currentToken = replica.captureTimeline("agent");
    expect(replica.submitTimelineAgent(currentToken, payload("current"))).toBe(true);
    expect(useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.title).toBe(
      "current",
    );
    expect(
      useSessionStore.getState().sessions[serverId]?.agents.get("agent")?.projectPlacement,
    ).toEqual(directoryPlacement);
    store.clearSession(serverId);
  });

  it("keeps a timeline-hydrated agent when a sequenced catch-up carries no entries", () => {
    const serverId = "agent-replica-timeline-membership";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );

    // A conversation opened from history arrives over its timeline, without the
    // project placement the directory carries, and is a member from then on.
    replica.submitTimelineAgent(replica.captureTimeline("agent"), payload("timeline only"));
    expect(useSessionStore.getState().sessions[serverId]?.agents.has("agent")).toBe(true);

    replica.commitChanges([], [], []);

    expect(useSessionStore.getState().sessions[serverId]?.agents.has("agent")).toBe(true);
    store.clearSession(serverId);
  });

  it("keeps every field of an unchanged agent through a changes-only read", () => {
    const serverId = "agent-replica-round-trip";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    const full: AgentSnapshotPayload = {
      ...payload("everything"),
      journal: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          sequence: 1,
          timestamp: "2026-07-17T00:00:30.000Z",
          text: "note",
        },
      ],
      questions: [
        {
          id: "00000000-0000-4000-8000-000000000002",
          question: "Which?",
          why: "Because",
          recommendedDefault: "This",
          askedAt: "2026-07-17T00:00:40.000Z",
          askedBy: "agent",
          status: "open",
        },
      ],
      tasks: [{ text: "task", completed: false, status: "in_progress" }],
      goalState: {
        status: "ready",
        goal: null,
        observedAt: "2026-07-17T00:00:50.000Z",
      },
      hosted: false,
      createdByAgentId: "creator",
      permissionWatchedByCreator: true,
      backgroundWork: [
        {
          id: "bg",
          kind: "command",
          status: "running",
          title: "watch",
          startedAt: "2026-07-17T00:00:10.000Z",
        },
      ],
      profile: { id: "p", name: "Profile" },
      quotaPausedAt: "2026-07-17T00:00:20.000Z",
      failedCarrySwitchId: "switch",
      historyLookup: { switchId: "switch", scope: "all" },
      usageLimitHold: { stoppedAt: "2026-07-17T00:00:25.000Z", attempts: 1 },
      workspaceId: "workspace",
      model: "gpt",
      defaultModelId: "gpt",
      features: [{ type: "toggle", id: "fast", label: "Fast", value: true }],
      thinkingOptionId: "high",
      status: "running",
      activeTurn: { turnId: "turn-1", startedAt: "2026-07-17T00:00:55.000Z" },
      lastUserMessageAt: "2026-07-17T00:00:55.000Z",
      currentModeId: "plan",
      availableModes: [{ id: "plan", label: "Plan" }],
      pendingPermissions: [
        { id: "perm", provider: "codex", name: "shell", kind: "tool", title: "ls" },
      ],
      persistence: { provider: "codex", sessionId: "session" },
      runtimeInfo: { provider: "codex", sessionId: "session", model: "gpt" },
      lastUsage: { inputTokens: 10, outputTokens: 5 },
      lastError: "boom",
      labels: { team: "a" },
      requiresAttention: true,
      attentionReason: "permission",
      attentionTimestamp: "2026-07-17T00:00:58.000Z",
      archivedAt: null,
      providerUnavailable: false,
    };
    const agent = () => useSessionStore.getState().sessions[serverId]?.agents.get("agent");
    replica.commitSnapshot([entry(full)], [], false);
    const read = agent();

    replica.commitChanges([], [], []);
    expect(agent()).toEqual(read);

    // A reload resumes over the stored complete agent instead of the store's.
    store.clearSession(serverId);
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const reloaded = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    reloaded.commitChanges([], [], [], new Map([["agent", read!]]));
    expect(agent()).toEqual(read);
    store.clearSession(serverId);
  });

  it("writes pending permissions only when an agent update changes them", () => {
    const serverId = "agent-replica-pending-permissions";
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    const replica = new AgentDirectoryReplica(
      serverId,
      () => undefined,
      () => undefined,
    );
    const pending = () => useSessionStore.getState().sessions[serverId]?.pendingPermissions;
    const request = (id: string, title: string) => ({
      id,
      provider: "codex" as const,
      name: "shell",
      kind: "tool" as const,
      title,
    });
    let revision = 0;
    const update = (requests: ReturnType<typeof request>[]) =>
      replica.applyDelta({
        kind: "upsert",
        agent: { ...payload(`revision ${++revision}`), pendingPermissions: requests },
        project: entry(payload("project")).project,
      });
    let writes = 0;
    const unsubscribe = useSessionStore.subscribe((state, previous) => {
      if (
        state.sessions[serverId]?.pendingPermissions !==
        previous.sessions[serverId]?.pendingPermissions
      ) {
        writes += 1;
      }
    });

    // Each update carries fresh request objects, so identity cannot stand in for equality.
    update([]);
    update([]);
    expect(writes).toBe(0);

    update([request("one", "Run ls")]);
    expect(writes).toBe(1);
    update([request("one", "Run ls")]);
    expect(writes).toBe(1);

    update([request("one", "Run rm")]);
    expect(writes).toBe(2);
    expect(pending()?.get("agent:one")?.request.title).toBe("Run rm");

    update([request("one", "Run rm"), request("two", "Run cat")]);
    expect(writes).toBe(3);
    expect(Array.from(pending()?.keys() ?? [])).toEqual(["agent:one", "agent:two"]);

    update([]);
    expect(writes).toBe(4);
    expect(pending()?.size).toBe(0);

    unsubscribe();
    store.clearSession(serverId);
  });
});
