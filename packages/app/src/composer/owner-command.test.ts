import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { findRunningOwnerCommandId, resolveOwnerCommand } from "./owner-command";

function ownerCommandItem(id: string, status: "running" | "completed"): StreamItem {
  return {
    kind: "tool_call",
    id: `agent_tool_paseo-owner-command:${id}`,
    timestamp: new Date(0),
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: `paseo-owner-command:${id}`,
        name: "owner_command",
        status,
        error: null,
        detail: { type: "shell", command: "sleep 60" },
      },
    },
  };
}

describe("owner commands in the composer", () => {
  it("reads a leading ! as a command only when the daemon offers them", () => {
    const line = { text: "  ! git status  ", hasAttachments: false };
    expect(resolveOwnerCommand({ ...line, supported: true })).toBe("git status");
    // An older daemon, or one without a password: the line is sent as a message, as before.
    expect(resolveOwnerCommand({ ...line, supported: false })).toBeNull();
    expect(resolveOwnerCommand({ ...line, hasAttachments: true, supported: true })).toBeNull();
    for (const text of ["!", "!   ", "wait! stop", "/exit"]) {
      expect(resolveOwnerCommand({ text, hasAttachments: false, supported: true })).toBeNull();
    }
  });

  it("offers to stop only the thread's own command while it runs", () => {
    expect(findRunningOwnerCommandId([ownerCommandItem("a", "running")])).toBe("a");
    expect(
      findRunningOwnerCommandId([
        ownerCommandItem("a", "running"),
        ownerCommandItem("a", "completed"),
      ]),
    ).toBeNull();
    // An agent's own tool call cannot take the owner command's place, whatever it is named.
    const agentCall = ownerCommandItem("b", "running");
    if (agentCall.kind === "tool_call" && agentCall.payload.source === "agent")
      agentCall.payload.data.callId = "toolu_1";
    expect(findRunningOwnerCommandId([agentCall])).toBeNull();
  });
});
