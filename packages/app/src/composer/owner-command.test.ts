import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import {
  decideOwnerCommand,
  findRunningOwnerCommandId,
  trackOwnerCommandIntent,
} from "./owner-command";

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
  const decide = (
    text: string,
    overrides: Partial<Parameters<typeof decideOwnerCommand>[0]> = {},
  ) =>
    decideOwnerCommand({
      text,
      hasAttachments: false,
      supported: true,
      typed: true,
      gesture: "send",
      ...overrides,
    });
  const message = { action: "message" };

  it("runs unasked only a single line the owner typed as a command and sent", () => {
    expect(decide("! git status ")).toEqual({ action: "run", command: "git status" });
    // An older daemon, or one without a password: the line is sent as a message, as before.
    expect(decide("! git status", { supported: false })).toEqual(message);
    expect(decide("! git status", { hasAttachments: true })).toEqual(message);
    // A leading space, markdown for an image, and text with no command stay messages.
    for (const text of ["!", "!   ", "wait! stop", "/exit", " ! git status", "![plan](a.png)"]) {
      expect(decide(text)).toEqual(message);
      expect(decide(text, { typed: false })).toEqual(message);
    }
    // Pasted, dictated or restored text, several lines, and the queue gesture all ask first,
    // with the exact text that would run.
    const ask = (command: string) => ({ action: "confirm", command });
    expect(decide("! git status", { typed: false })).toEqual(ask("git status"));
    expect(decide("! git status", { gesture: "queue" })).toEqual(ask("git status"));
    expect(decide("! echo a\nrm -rf build")).toEqual(ask("echo a\nrm -rf build"));
    expect(decide("!important\n\nSee the notes below.", { typed: false })).toEqual(
      ask("important\n\nSee the notes below."),
    );
  });

  it("counts a command as typed only from a typed ! onward", () => {
    const type = (texts: string[], from = { text: "", typed: false }) =>
      texts.reduce((state, text) => trackOwnerCommandIntent(state, text, "typed"), from);
    expect(type(["!", "!l", "!ls"])).toEqual({ text: "!ls", typed: true });
    // Pasted whole, or a ! put in front of text that was already there.
    expect(type(["!ls"]).typed).toBe(false);
    expect(type(["l", "ls", "!ls"]).typed).toBe(false);
    // Text the box was given: a restored draft, dictation, a completion.
    const typed = type(["!", "!l"]);
    expect(trackOwnerCommandIntent(typed, "!l -a from dictation", "replaced").typed).toBe(false);
    expect(type(["!ls -la"], trackOwnerCommandIntent(typed, "!ls -l", "replaced")).typed).toBe(
      false,
    );
    expect(type(["l", "!"], typed).typed).toBe(true);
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
