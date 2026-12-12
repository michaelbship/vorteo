import { describe, expect, it } from "vitest";
import { continuesTimelineTurn, isTimelineTurnTrigger } from "./timeline-turn";

describe("timeline-turn", () => {
  it("recognizes user messages, agent messages, heartbeats, and daemon-stamped task notifications as triggers", () => {
    expect(isTimelineTurnTrigger({ type: "user_message" })).toBe(true);
    expect(
      isTimelineTurnTrigger({
        type: "tool_call",
        name: "agent_notification",
        agentMessage: { event: "finished", sender: { id: "worker" }, text: "Done" },
      }),
    ).toBe(true);
    expect(isTimelineTurnTrigger({ type: "tool_call", name: "heartbeat" })).toBe(true);
    expect(
      isTimelineTurnTrigger({
        type: "tool_call",
        name: "task_notification",
        metadata: { synthetic: true, source: "claude_task_notification" },
      }),
    ).toBe(true);
    expect(
      isTimelineTurnTrigger({
        type: "tool_call",
        name: "task_notification",
        metadata: { synthetic: true, source: "background_task_notification" },
      }),
    ).toBe(true);
  });

  it("does not treat unstamped task_notification calls or ordinary tool calls as triggers", () => {
    expect(isTimelineTurnTrigger({ type: "tool_call", name: "Bash" })).toBe(false);
    expect(isTimelineTurnTrigger({ type: "tool_call", name: "task_notification" })).toBe(false);
    expect(
      isTimelineTurnTrigger({
        type: "tool_call",
        name: "task_notification",
        metadata: { source: "claude_task_notification" },
      }),
    ).toBe(false);
    expect(
      isTimelineTurnTrigger({
        type: "tool_call",
        name: "task_notification",
        metadata: { synthetic: true, source: "untrusted_tool" },
      }),
    ).toBe(false);
  });

  it("splits turns on daemon-stamped task notifications when turn IDs are absent", () => {
    const taskNotif = {
      type: "tool_call",
      name: "task_notification",
      metadata: { synthetic: true, source: "claude_task_notification" },
    };
    expect(continuesTimelineTurn(undefined, undefined, isTimelineTurnTrigger(taskNotif))).toBe(
      false,
    );
    expect(continuesTimelineTurn("turn-1", "turn-1", isTimelineTurnTrigger(taskNotif))).toBe(true);
    expect(continuesTimelineTurn("turn-1", "turn-2", isTimelineTurnTrigger(taskNotif))).toBe(false);
  });
});
