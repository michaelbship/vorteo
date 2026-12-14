// @vitest-environment jsdom
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { useProjectNames } from "./project-names";
import { useFactoryAgentsByHost, useProjectThreadQuestions } from "./session-reads";

vi.hoisted(async () => {
  globalThis.React = await import("react");
});

const HOST = "host-a";
const AT = new Date("2026-03-08T10:00:00.000Z");

function agent(id: string, fields: Partial<Agent> = {}): Agent {
  return {
    serverId: HOST,
    id,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: AT,
    updatedAt: AT,
    lastUserMessageAt: null,
    lastActivityAt: AT,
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
    lastError: null,
    title: id,
    cwd: "/repo",
    model: null,
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    archivedAt: null,
    parentAgentId: null,
    labels: {},
    ...fields,
  } as Agent;
}

function workspace(id: string, projectId: string, projectDisplayName: string): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id,
    projectId,
    projectDisplayName,
    projectRootPath: `/repo/${projectId}`,
    workspaceDirectory: `/repo/${projectId}/${id}`,
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function question(askedBy: string): AgentQuestion {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    question: "Which first?",
    why: "It decides the order.",
    recommendedDefault: "A",
    askedAt: "2026-03-08T10:01:00.000Z",
    askedBy,
    status: "open",
  } as AgentQuestion;
}

function seed(agents: Agent[], workspaces: WorkspaceDescriptor[]): void {
  const store = useSessionStore.getState();
  store.initializeSession(HOST, null as unknown as DaemonClient);
  store.setAgents(HOST, new Map(agents.map((entry) => [entry.id, entry])));
  store.setWorkspaces(HOST, new Map(workspaces.map((entry) => [entry.id, entry])));
}

/** A streamed token: replaces the sessions object, leaves agents and workspaces alone. */
function chatWrite(text: string): void {
  useSessionStore.getState().setAgentStreamState(HOST, "a1", {
    head: [{ kind: "assistant_message", id: "m1", text, timestamp: AT }],
  });
}

function replaceAgent(id: string, fields: Partial<Agent>): void {
  useSessionStore.getState().setAgents(HOST, (previous) => {
    const next = new Map(previous);
    const current = next.get(id);
    if (!current) throw new Error(`agent ${id} is missing`);
    next.set(id, { ...current, ...fields });
    return next;
  });
}

function moveWorkspace(id: string, projectId: string, projectDisplayName: string): void {
  useSessionStore.getState().setWorkspaces(HOST, (previous) => {
    const next = new Map(previous);
    next.set(id, workspace(id, projectId, projectDisplayName));
    return next;
  });
}

afterEach(() => {
  useSessionStore.getState().clearSession(HOST);
});

describe("Factory session reads", () => {
  // These hooks used to select whole sessions, which every streamed token replaces. They must
  // stay put through chat writes and still follow the changes their views show.
  it("keeps the board's agents through chat writes and follows a usage change", () => {
    seed([agent("a1"), agent("a2")], [workspace("w1", "p1", "Shop")]);
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useFactoryAgentsByHost();
    });
    const first = result.current;
    const settled = renders;

    for (let token = 0; token < 10; token += 1) act(() => chatWrite(`token ${token}`));
    expect(renders).toBe(settled);
    expect(result.current).toBe(first);

    const usage: Agent["lastUsage"] = { inputTokens: 1200, outputTokens: 300 };
    act(() => replaceAgent("a2", { lastUsage: usage }));
    expect(result.current).not.toBe(first);
    expect(result.current[HOST]?.get("a2")?.lastUsage).toEqual(usage);
  });

  it("keeps a project's questions through chat writes and follows a question and a move", () => {
    seed(
      [agent("a1", { workspaceId: "w1" }), agent("a2", { workspaceId: "w2" })],
      [workspace("w1", "p1", "Shop"), workspace("w2", "p2", "Docs")],
    );
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useProjectThreadQuestions(HOST, "p1");
    });
    expect(result.current).toEqual([]);
    const settled = renders;

    for (let token = 0; token < 10; token += 1) act(() => chatWrite(`token ${token}`));
    expect(renders).toBe(settled);

    act(() => replaceAgent("a1", { questions: [question("a1")] }));
    expect(result.current.map((thread) => thread.agentId)).toEqual(["a1"]);

    // a2 asks too, then its workspace moves into the project.
    act(() => replaceAgent("a2", { questions: [question("a2")] }));
    expect(result.current.map((thread) => thread.agentId)).toEqual(["a1"]);
    act(() => moveWorkspace("w2", "p1", "Shop"));
    expect(result.current.map((thread) => thread.agentId).sort()).toEqual(["a1", "a2"]);
  });

  it("keeps one name lookup through chat writes and follows a rename", () => {
    seed([agent("a1", { workspaceId: "w1" })], [workspace("w1", "p1", "Shop")]);
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useProjectNames();
    });
    const first = result.current;
    expect(first(HOST, "p1")).toBe("Shop");
    const settled = renders;

    for (let token = 0; token < 10; token += 1) act(() => chatWrite(`token ${token}`));
    expect(renders).toBe(settled);
    expect(result.current).toBe(first);

    act(() =>
      useSessionStore
        .getState()
        .setWorkspaces(HOST, new Map([["w1", workspace("w1", "p1", "Storefront")]])),
    );
    expect(result.current).not.toBe(first);
    expect(result.current(HOST, "p1")).toBe("Storefront");
  });
});
