import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { buildAgentStreamRenderModel } from "./model";
import { layoutStream } from "./layout";
import { resolveStreamRenderStrategy } from "./strategy-resolver";
import { continuesTurn } from "./turn-membership";

function at(second: number): Date {
  return new Date(`2026-01-01T00:00:${second.toString().padStart(2, "0")}.000Z`);
}

function user(id: string, second: number, turnId: string): StreamItem {
  return { kind: "user_message", id, text: id, timestamp: at(second), turnId };
}

function assistant(
  id: string,
  second: number,
  turnId: string,
): Extract<StreamItem, { kind: "assistant_message" }> {
  return { kind: "assistant_message", id, text: id, timestamp: at(second), turnId };
}

function runningTool(id: string, second: number, turnId: string): StreamItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at(second),
    turnId,
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: id,
        name: "Bash",
        status: "running",
        error: null,
        detail: { type: "unknown", input: null, output: null },
      },
    },
  };
}

function layoutFor(items: StreamItem[], isTurnActive: boolean) {
  const model = buildAgentStreamRenderModel({
    isTurnActive,
    activeTurnStartedAt: isTurnActive ? at(1) : null,
    tail: items,
    head: [],
    platform: "web",
    isMobileBreakpoint: false,
  });
  return {
    model,
    layout: layoutStream({
      strategy: resolveStreamRenderStrategy({ platform: "web", isMobileBreakpoint: false }),
      isTurnActive,
      history: model.segments.historyMounted,
      liveHead: model.segments.liveHead,
      timingByItemId: model.turnTiming.byItemId,
    }),
  };
}

function completedFooterIds(layout: ReturnType<typeof layoutFor>["layout"]): string[] {
  return [
    ...layout.history.flatMap((row) => (row.completedFooter ? [row.completedFooter.itemId] : [])),
    ...layout.liveHead.flatMap((row) => (row.completedFooter ? [row.completedFooter.itemId] : [])),
    ...(layout.auxiliaryTurnFooter ? [layout.auxiliaryTurnFooter.itemId] : []),
  ];
}

describe("canonical turn membership", () => {
  it("keeps command and daemon errors out of the previous reply footer", () => {
    const { model, layout } = layoutFor(
      [
        user("prompt", 0, "first"),
        { ...assistant("answer", 2, "first"), model: "opus" },
        runningTool("last-tool", 4, "first"),
        {
          kind: "assistant_message",
          id: "command-error",
          timestamp: new Date("2026-01-02T00:00:00Z"),
          text: "[Error] Command failed",
        },
        {
          kind: "assistant_message",
          id: "system-error",
          timestamp: new Date("2026-01-02T00:00:01Z"),
          text: "[System Error] Request rejected",
        },
      ],
      false,
    );

    expect(model.turnTiming.byItemId.get("answer")).toEqual({
      completedAt: at(4),
      durationMs: 4000,
      model: "opus",
    });
    expect(model.turnTiming.byItemId.has("command-error")).toBe(false);
    expect(model.turnTiming.byItemId.has("system-error")).toBe(false);
    expect(completedFooterIds(layout)).toEqual(["answer"]);
  });

  it("keeps daemon system-error-* and replayed quota_exhausted rows out of the previous reply footer and copy", () => {
    const items: StreamItem[] = [
      user("prompt", 0, "first"),
      { ...assistant("answer", 2, "first"), model: "opus" },
      runningTool("last-tool", 4, "first"),
      {
        kind: "assistant_message",
        id: "daemon-system-error",
        messageId: "system-error-1234",
        timestamp: new Date("2026-01-02T00:00:01Z"),
        text: "[System Error] Provider disconnected",
      },
      {
        kind: "assistant_message",
        id: "replayed-quota-stop",
        messageId: "provider-uuid-5678",
        timestamp: new Date("2026-01-02T00:00:02Z"),
        text: "[System Error] Usage limit reached (code: quota_exhausted)",
      },
    ];
    const { model, layout } = layoutFor(items, false);

    expect(model.turnTiming.byItemId.get("answer")).toEqual({
      completedAt: at(4),
      durationMs: 4000,
      model: "opus",
    });
    expect(model.turnTiming.byItemId.has("daemon-system-error")).toBe(false);
    expect(model.turnTiming.byItemId.has("replayed-quota-stop")).toBe(false);
    expect(completedFooterIds(layout)).toEqual(["answer"]);

    const strategy = resolveStreamRenderStrategy({ platform: "web", isMobileBreakpoint: false });
    const answerRow = layout.history.find((row) => row.completedFooter?.itemId === "answer");
    expect(answerRow?.completedFooter).toBeDefined();
    expect(
      strategy.collectAssistantResponseContent(
        answerRow!.completedFooter!.items,
        answerRow!.completedFooter!.startIndex,
      ),
    ).toBe("answer");
  });

  it("keeps a forkable footer on a failed turn whose only output is a system error", () => {
    const failedError: StreamItem = {
      kind: "assistant_message",
      id: "failed-turn-error",
      timestamp: at(2),
      text: "[System Error] Requested mock provider failure",
      timelineCursor: { epoch: "e1", seq: 2 },
    };
    const { model, layout } = layoutFor([user("prompt", 0, "failed"), failedError], false);

    expect(model.turnTiming.byItemId.has("failed-turn-error")).toBe(false);
    expect(completedFooterIds(layout)).toEqual(["failed-turn-error"]);
    expect(layout.auxiliaryTurnFooter?.timing).toBeUndefined();
    const strategy = resolveStreamRenderStrategy({ platform: "web", isMobileBreakpoint: false });
    expect(
      strategy.collectAssistantResponseContent(
        layout.auxiliaryTurnFooter!.items,
        layout.auxiliaryTurnFooter!.startIndex,
      ),
    ).toBe("[System Error] Requested mock provider failure");

    // Also works across a history / liveHead segment split and when followed by another prompt.
    const splitLayout = layoutStream({
      strategy,
      isTurnActive: false,
      history: [user("prompt", 0, "failed")],
      liveHead: [failedError],
      timingByItemId: new Map(),
    });
    expect(completedFooterIds(splitLayout)).toEqual(["failed-turn-error"]);

    const followed = layoutFor(
      [
        user("prompt", 0, "failed"),
        failedError,
        user("retry", 5, "second"),
        assistant("recovered", 7, "second"),
      ],
      false,
    );
    expect(completedFooterIds(followed.layout)).toEqual(["failed-turn-error", "recovered"]);
  });

  it("keeps one copyable response when a command error arrives between reply chunks", () => {
    const items: StreamItem[] = [
      user("prompt", 0, "run"),
      { ...assistant("I checked Monday.", 2, "run"), model: "opus" },
      {
        kind: "assistant_message",
        id: "command-error",
        timestamp: at(3),
        text: "[Error] Command failed",
      },
    ];
    expect(completedFooterIds(layoutFor(items, true).layout)).toEqual([]);

    const { layout } = layoutFor(
      [
        ...items,
        user("Also check Tuesday", 3, "run"),
        assistant("Tuesday is also open.", 4, "run"),
      ],
      false,
    );

    const footer = layout.auxiliaryTurnFooter;
    if (!footer) throw new Error("Expected the completed reply footer");
    const strategy = resolveStreamRenderStrategy({ platform: "web", isMobileBreakpoint: false });
    expect(strategy.collectAssistantResponseContent(footer.items, footer.startIndex)).toBe(
      "I checked Monday.\n\nTuesday is also open.",
    );
    expect(completedFooterIds(layout)).toEqual(["Tuesday is also open."]);
    expect(footer.timing).toEqual({ completedAt: at(4), durationMs: 4000, model: "opus" });
  });

  it("keeps both reply footers when a switch resumes work without another prompt", () => {
    const { layout } = layoutFor(
      [
        user("prompt", 0, "first"),
        { ...assistant("before", 4, "first"), model: "opus" },
        {
          kind: "profile_switch",
          id: "switch",
          switchId: "switch",
          timestamp: at(20),
          reason: "manual",
          from: { provider: "claude", model: "opus" },
          to: { provider: "claude", model: "haiku" },
          carriedContextChars: 0,
        },
        { ...assistant("after", 23, "second"), model: "haiku" },
      ],
      false,
    );

    expect(completedFooterIds(layout)).toEqual(["before", "after"]);
    expect(layout.history.find((row) => row.item.id === "before")?.completedFooter?.timing).toEqual(
      { completedAt: at(4), durationMs: 4000, model: "opus" },
    );
    expect(layout.auxiliaryTurnFooter?.timing).toEqual({
      completedAt: at(23),
      durationMs: 3000,
      model: "haiku",
    });
  });

  it("uses trigger fallback for missing IDs without pretending to recover batching", () => {
    const previous = assistant("reply", 1, "first");
    const trigger = runningTool("heartbeat", 2, "first");
    if (trigger.kind !== "tool_call" || trigger.payload.source !== "agent")
      throw new Error("Expected agent tool");
    trigger.payload.data.name = "heartbeat";
    expect(continuesTurn(previous, trigger)).toBe(true);
    delete trigger.turnId;
    expect(continuesTurn(previous, trigger)).toBe(false);
    trigger.payload.data.name = "agent_message";
    trigger.payload.data.agentMessage = {
      event: "finished",
      sender: { id: "worker" },
      text: "Done",
    };
    expect(continuesTurn(previous, trigger)).toBe(false);
  });

  it("stops tagged traversal at every mismatching turn ID", () => {
    expect(continuesTurn(assistant("first", 1, "turn-1"), runningTool("next", 2, "turn-2"))).toBe(
      false,
    );
    expect(continuesTurn(runningTool("first", 1, "turn-1"), assistant("next", 2, "turn-1"))).toBe(
      true,
    );
  });

  it("renders a separate footer for each canonical turn without visible prompts", () => {
    const items = [
      user("prompt", 1, "turn-1"),
      assistant("first reply", 2, "turn-1"),
      runningTool("heartbeat-1-tool", 3, "turn-2"),
      assistant("heartbeat-1-reply", 4, "turn-2"),
      runningTool("heartbeat-2-tool", 5, "turn-3"),
      assistant("heartbeat-2-reply", 6, "turn-3"),
    ];

    const completed = layoutFor(items, false);

    expect(completedFooterIds(completed.layout)).toEqual([
      "first reply",
      "heartbeat-1-reply",
      "heartbeat-2-reply",
    ]);
    expect(completed.layout.auxiliaryTurnFooter?.timing).toEqual({
      completedAt: at(6),
      durationMs: null,
    });
  });

  it.each([
    [
      "Claude",
      (turnId: string) => [
        user("prompt", 1, turnId),
        runningTool("sleep", 2, turnId),
        user("hello", 3, turnId),
      ],
    ],
    [
      "Codex",
      (turnId: string) => [
        user("prompt", 1, turnId),
        assistant("preface", 2, turnId),
        runningTool("sleep", 3, turnId),
        user("hello", 4, turnId),
      ],
    ],
  ] as const)("keeps %s-shaped active steers in one visible turn", (_provider, build) => {
    const turnId = "turn-1";
    const active = layoutFor(build(turnId), true);

    expect(completedFooterIds(active.layout)).toEqual([]);
    expect(active.model.turnTiming.runningStartedAt).toEqual(at(1));

    const completedItems = [...build(turnId), assistant("done", 9, turnId)];
    const completed = layoutFor(completedItems, false);
    expect(completedFooterIds(completed.layout)).toEqual(["done"]);
    expect(completed.model.turnTiming.byItemId.get("done")).toMatchObject({
      completedAt: at(9),
      durationMs: 8000,
    });
  });
});
