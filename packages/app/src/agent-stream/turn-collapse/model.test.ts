import { describe, expect, it } from "vitest";
import type { StreamItem, ToolCallItem } from "@/types/stream";
import { collapseTurns, type CollapseTurnsInput } from "./model";

const at = new Date("2026-01-01T00:00:00.000Z");

function user(id: string): StreamItem {
  return { kind: "user_message", id, text: id, timestamp: at };
}

function reply(id: string): StreamItem {
  return { kind: "assistant_message", id, text: id, timestamp: at };
}

function thought(id: string): StreamItem {
  return { kind: "thought", id, text: id, timestamp: at, status: "ready" };
}

function shell(id: string): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at,
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: id,
        name: "Bash",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "ls" },
      },
    },
  };
}

function publish(id: string): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at,
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: id,
        name: "mcp__paseo__publish_artifact",
        status: "completed",
        error: null,
        detail: {
          type: "unknown",
          input: { title: "Mock", kind: "web", lineage: "mock" },
          output: { output: { versionId: "IzTshOU_TTdNxsO0xgY3rABC", lineage: "mock" } },
        },
      },
    },
  };
}

function collapse(tail: StreamItem[], options: Partial<CollapseTurnsInput> = {}) {
  return collapseTurns({
    tail,
    isLatestTurnOpen: false,
    expandedHostIds: new Set(),
    getGroupedCalls: () => undefined,
    ...options,
  });
}

const ids = (items: StreamItem[]) => items.map((item) => item.id);

describe("collapseTurns", () => {
  it("maps hidden rows only while their turn is closed", () => {
    const result = collapse([user("u1"), shell("c1"), reply("final")]);
    expect(result.hostIdByHiddenRowId.get("c1")).toBe("u1");
    const expanded = collapse([user("u1"), shell("c1"), reply("final")], {
      expandedHostIds: new Set(["u1"]),
    });
    expect(expanded.hostIdByHiddenRowId.size).toBe(0);
  });
  it("keeps lifecycle events and compaction recognizable beside a semantic action summary", () => {
    const create = shell("create");
    if (create.payload.source !== "agent") throw new Error("Expected agent tool");
    create.payload.data.name = "mcp__paseo__create_agent";
    create.payload.data.detail = { type: "unknown", input: { title: "Side fix" }, output: null };
    const finished = shell("finished");
    if (finished.payload.source !== "agent") throw new Error("Expected agent tool");
    finished.payload.data.name = "agent_notification";
    finished.payload.data.agentMessage = {
      event: "finished",
      sender: { id: "worker", title: "PR helper" },
      text: "Finished",
    };
    const items: StreamItem[] = [
      user("u1"),
      create,
      finished,
      {
        kind: "compaction",
        id: "compaction",
        timestamp: at,
        status: "completed",
      } satisfies StreamItem,
      shell("bash"),
      reply("done"),
    ].map((item) => Object.assign(item, { turnId: "same-run" }));
    const result = collapse(items);
    expect(ids(result.tail)).toEqual(["u1", "finished", "compaction", "done"]);
    expect(result.turnsByHostId.get("u1")?.summary.tools).toMatchObject({
      commandCount: 1,
      otherToolCount: 0,
      paseoActions: { "Created agent": 1 },
    });
  });

  it("folds a finished turn's work into its user message and keeps the reply", () => {
    const result = collapse([
      user("u1"),
      thought("t1"),
      reply("early"),
      shell("c1"),
      shell("c2"),
      reply("final"),
    ]);

    expect(ids(result.tail)).toEqual(["u1", "final"]);
    expect(result.turnsByHostId.get("u1")).toEqual({
      hostId: "u1",
      expanded: false,
      summary: {
        tools: expect.objectContaining({ commandCount: 2 }),
      },
    });
    expect(result.hostIdByFoldedMessageId.get("early")).toBe("u1");
  });

  it("shows an expanded turn's work as nested rows between the prompt and the reply", () => {
    const result = collapse([user("u1"), thought("t1"), shell("c1"), reply("final")], {
      expandedHostIds: new Set(["u1"]),
    });

    expect(ids(result.tail)).toEqual(["u1", "t1", "c1", "final"]);
    expect([...result.nestedItemIds]).toEqual(["t1", "c1"]);
    expect(result.turnsByHostId.get("u1")?.expanded).toBe(true);
  });

  it("leaves the latest turn alone while it is still producing output", () => {
    const tail = [user("u1"), shell("c1"), reply("r1"), user("u2"), shell("c2"), reply("r2")];

    const result = collapse(tail, { isLatestTurnOpen: true });

    expect(ids(result.tail)).toEqual(["u1", "r1", "u2", "c2", "r2"]);
    expect([...result.turnsByHostId.keys()]).toEqual(["u1"]);
  });

  it("keeps rows after the reply, and turns with no work before the reply, as they are", () => {
    const result = collapse([
      user("u1"),
      shell("c1"),
      reply("r1"),
      shell("after"),
      user("u2"),
      reply("r2"),
    ]);

    expect(ids(result.tail)).toEqual(["u1", "r1", "after", "u2", "r2"]);
    expect([...result.turnsByHostId.keys()]).toEqual(["u1"]);
  });

  it("does not fold a turn that only thought before its reply", () => {
    const tail = [user("u1"), thought("t1"), reply("r1")];

    const result = collapse(tail);

    expect(result.tail).toBe(tail);
    expect(result.turnsByHostId.size).toBe(0);
  });

  it("does not fold a turn without a reply or whose prompt is above the loaded history", () => {
    const tail = [shell("c0"), reply("r0"), user("u1"), shell("c1")];

    const result = collapse(tail);

    expect(result.tail).toBe(tail);
    expect(result.turnsByHostId.size).toBe(0);
  });

  it("keeps a completed response folded when a promptless canonical turn starts", () => {
    const first = [user("u1"), shell("c1"), reply("r1")].map((item) =>
      Object.assign(item, { turnId: "first" }),
    );
    const next = { ...shell("heartbeat"), turnId: "second" };
    const result = collapse([...first, next], { isLatestTurnOpen: true });
    expect(ids(result.tail)).toEqual(["u1", "r1", "heartbeat"]);
    expect(result.turnsByHostId.has("u1")).toBe(true);
  });

  it("keeps a published artifact's tile visible when the turn folds", () => {
    const result = collapse([user("u1"), shell("c1"), publish("p1"), shell("c2"), reply("final")]);
    expect(ids(result.tail)).toEqual(["u1", "p1", "final"]);
  });

  it("keeps mid-turn messages visible when work is folded", () => {
    const tail = [user("prompt"), shell("work"), user("steer"), shell("more"), reply("done")];
    for (const item of tail) item.turnId = "same-turn";
    const result = collapse(tail);
    expect(ids(result.tail)).toEqual(["prompt", "steer", "done"]);
    expect(result.hostIdByFoldedMessageId.has("steer")).toBe(false);
  });

  it("reveals every raw call inside an expanded turn", () => {
    const calls = [shell("one"), shell("two")];
    const result = collapse([user("prompt"), calls[0]!, reply("done")], {
      expandedHostIds: new Set(["prompt"]),
      getGroupedCalls: (id) => (id === "one" ? calls : undefined),
    });
    expect(ids(result.tail)).toEqual(["prompt", "one", "two", "done"]);
    expect([...result.nestedItemIds]).toEqual(["one", "two"]);
  });

  it("counts every call a tool-call group row stands for", () => {
    const group = [shell("c1"), shell("c2"), shell("c3")];
    const result = collapse([user("u1"), group[0]!, reply("final")], {
      getGroupedCalls: (itemId) => (itemId === "c1" ? group : undefined),
    });

    expect(result.turnsByHostId.get("u1")?.summary).toMatchObject({
      tools: { commandCount: 3 },
    });
  });

  it("keeps every assistant reply readable across daemon-stamped task_notification wakeups with or without shared turnId", () => {
    const stampedTaskNotif = (id: string, turnId?: string): ToolCallItem => ({
      kind: "tool_call",
      id,
      timestamp: at,
      ...(turnId ? { turnId } : {}),
      payload: {
        source: "agent",
        data: {
          provider: "claude",
          callId: id,
          name: "task_notification",
          status: "completed",
          error: null,
          detail: { type: "plain_text", text: "Background task finished" },
          metadata: { synthetic: true, source: "claude_task_notification" },
        },
      },
    });

    for (const sharedTurnId of [undefined, "same-run"]) {
      const tag = <T extends StreamItem>(item: T): T =>
        sharedTurnId ? { ...item, turnId: sharedTurnId } : item;
      const items: StreamItem[] = [
        tag(user("u1")),
        tag(shell("c1")),
        tag(reply("reply-a")),
        stampedTaskNotif("wake-1", sharedTurnId),
        tag(shell("c2")),
        tag(reply("reply-b")),
        stampedTaskNotif("wake-2", sharedTurnId),
        tag(reply("Posted comment, standing by.")),
      ];

      const result = collapse(items);
      expect(ids(result.tail)).toEqual([
        "u1",
        "reply-a",
        "wake-1",
        "reply-b",
        "wake-2",
        "Posted comment, standing by.",
      ]);
      expect(result.turnsByHostId.get("u1")?.summary.tools).toMatchObject({ commandCount: 1 });
      expect(result.turnsByHostId.get("wake-1")?.summary.tools).toMatchObject({ commandCount: 1 });
      expect(result.turnsByHostId.has("wake-2")).toBe(false);
    }
  });

  it("preserves substantive and yielded replies when Antigravity wakes without trigger rows while folding 50 tool calls into one strip", () => {
    const atSec = (seconds: number) => new Date(at.getTime() + seconds * 1000);
    const timedShell = (id: string, seconds: number): ToolCallItem => ({
      ...shell(id),
      timestamp: atSec(seconds),
      turnId: "single-acp-run",
    });
    const timedReply = (id: string, text: string, seconds: number): StreamItem => ({
      kind: "assistant_message",
      id,
      text,
      timestamp: atSec(seconds),
      turnId: "single-acp-run",
    });

    const initialTools = Array.from({ length: 50 }, (_, index) =>
      timedShell(`c-${index + 1}`, index + 1),
    );
    const items: StreamItem[] = [
      { ...user("u1"), timestamp: atSec(0), turnId: "single-acp-run" },
      ...initialTools,
      timedReply(
        "reply-a",
        "Opened PR #841 and kicked off CI.\n\n- Lint passed\n- Tests running",
        55,
      ),
      timedShell("c-51", 180),
      timedReply("reply-b", "Subagent finished verifying the build.", 185),
      timedShell("c-52", 260),
      timedReply("reply-c", "Posted comment, standing by.", 262),
    ];

    const collapsed = collapse(items);
    expect(ids(collapsed.tail)).toEqual(["u1", "reply-a", "reply-b", "reply-c"]);
    expect(collapsed.turnsByHostId.get("u1")?.summary.tools).toMatchObject({ commandCount: 52 });
    expect(collapsed.hostIdByFoldedMessageId.has("reply-a")).toBe(false);
    expect(collapsed.hostIdByFoldedMessageId.has("reply-b")).toBe(false);

    const expanded = collapse(items, { expandedHostIds: new Set(["u1"]) });
    expect(expanded.tail).toHaveLength(items.length);
    expect(expanded.nestedItemIds.has("c-1")).toBe(true);
    expect(expanded.nestedItemIds.has("c-52")).toBe(true);
    expect(expanded.nestedItemIds.has("reply-a")).toBe(false);
    expect(expanded.nestedItemIds.has("reply-b")).toBe(false);
  });

  it("folds multi-line and long in-turn commentary before tool calls behind the turn summary", () => {
    const atMs = (ms: number) => new Date(at.getTime() + ms);
    const commentary =
      "Inspecting the scroll container and layout effect.\n\nChecking how rows settle across rapid updates before applying the fix to the scroll anchor hook in packages/app/src/hooks/use-scroll-anchor.ts.";
    const items: StreamItem[] = [
      { ...user("u1"), timestamp: atMs(0), turnId: "active-turn" },
      {
        kind: "assistant_message",
        id: "intro",
        text: commentary,
        timestamp: atMs(100),
        turnId: "active-turn",
      },
      { ...thought("t1"), timestamp: atMs(250), turnId: "active-turn" },
      { ...shell("c1"), timestamp: atMs(400), turnId: "active-turn" },
      {
        kind: "assistant_message",
        id: "mid",
        text: "Now updating the scroll threshold.\nRunning the burst script next.",
        timestamp: atMs(1200),
        turnId: "active-turn",
      },
      { ...shell("c2"), timestamp: atMs(1400), turnId: "active-turn" },
      { ...reply("final"), timestamp: atMs(2200), turnId: "active-turn" },
    ];

    const result = collapse(items);
    expect(ids(result.tail)).toEqual(["u1", "final"]);
    expect(result.hostIdByFoldedMessageId.get("intro")).toBe("u1");
    expect(result.hostIdByFoldedMessageId.get("mid")).toBe("u1");
    expect(result.turnsByHostId.get("u1")?.summary.tools).toMatchObject({ commandCount: 2 });
  });

  it("does not emit an empty turn summary when yielded replies have no tools between them", () => {
    const items: StreamItem[] = [
      { ...user("u1"), timestamp: at, turnId: "run" },
      {
        kind: "assistant_message",
        id: "reply-a",
        text: "First substantive report.\n\nDetails below.",
        timestamp: at,
        turnId: "run",
      },
      {
        ...reply("reply-b"),
        timestamp: new Date(at.getTime() + 20_000),
        turnId: "run",
      },
    ];
    const result = collapse(items);
    expect(result.tail).toBe(items);
    expect(result.turnsByHostId.size).toBe(0);
  });
});
