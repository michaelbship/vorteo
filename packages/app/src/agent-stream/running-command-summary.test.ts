import type { StreamItem } from "@/types/stream";
import { describe, expect, it } from "vitest";
import {
  createInitialTypewriterState,
  resolveLatestTurnActivity,
  stepTypewriterState,
  syncTypewriterTarget,
} from "./running-command-summary";

function userItem(id: string): StreamItem {
  return {
    kind: "user_message",
    id,
    text: "Run diagnostics",
    timestamp: new Date("2026-12-07T12:00:00Z"),
  };
}

function shellToolItem(
  callId: string,
  command: string,
  status: "running" | "completed" = "completed",
): StreamItem {
  return {
    kind: "tool_call",
    id: `agent_tool_${callId}`,
    timestamp: new Date("2026-12-07T12:00:05Z"),
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId,
        name: "shell",
        status,
        error: null,
        detail: { type: "shell", command },
      },
    },
  };
}

function readToolItem(
  callId: string,
  filePath: string,
  status: "running" | "completed" = "completed",
): StreamItem {
  return {
    kind: "tool_call",
    id: `agent_tool_${callId}`,
    timestamp: new Date("2026-12-07T12:00:06Z"),
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId,
        name: "read_file",
        status,
        error: null,
        detail: { type: "read", filePath },
      },
    },
  };
}

function thoughtItem(
  id: string,
  text: string,
  status: "loading" | "ready" = "loading",
): StreamItem {
  return {
    kind: "thought",
    id,
    text,
    timestamp: new Date("2026-12-07T12:00:07Z"),
    status,
  };
}

describe("resolveLatestTurnActivity", () => {
  it("extracts the first line of the latest shell command in the current turn and ignores earlier turns", () => {
    const items: StreamItem[] = [
      userItem("u-1"),
      shellToolItem("c-old", "echo old-turn"),
      userItem("u-2"),
      shellToolItem("c-1", "git log -n 20 --oneline\necho second line", "completed"),
    ];
    expect(resolveLatestTurnActivity(items, null)).toEqual({
      id: "c-1",
      kind: "command",
      text: "git log -n 20 --oneline",
    });

    // When a new turn just started with no tool calls yet, never leak a previous turn's command.
    expect(
      resolveLatestTurnActivity(
        [userItem("u-1"), shellToolItem("c-old", "ls"), userItem("u-2")],
        null,
      ),
    ).toBeNull();
  });

  it("prefers a currently running command over an earlier completed one and formats non-shell tools with relative paths", () => {
    const items: StreamItem[] = [
      userItem("u-1"),
      shellToolItem("c-run", "npm run typecheck", "running"),
      readToolItem("c-done", "/repo/src/world/water/surface.ts", "completed"),
    ];
    expect(resolveLatestTurnActivity(items, null, "/repo")).toEqual({
      id: "c-run",
      kind: "command",
      text: "npm run typecheck",
    });

    const head: StreamItem[] = [
      readToolItem("c-read", "/repo/src/world/water/surface.ts", "running"),
    ];
    expect(resolveLatestTurnActivity(items, head, "/repo")).toEqual({
      id: "c-read",
      kind: "command",
      text: "Read src/world/water/surface.ts",
    });
  });

  it("surfaces live markdown-stripped thinking when the agent is thinking and skips empty redacted thoughts", () => {
    const items: StreamItem[] = [
      userItem("u-1"),
      shellToolItem("c-1", "git status", "completed"),
      thoughtItem(
        "t-1",
        "**Checking sidebar spacing**\n- Inspecting `TurnCopyButton` padding across touch devices",
        "loading",
      ),
    ];
    expect(resolveLatestTurnActivity(items, null)).toEqual({
      id: "t-1",
      kind: "thought",
      text: "Inspecting TurnCopyButton padding across touch devices",
    });

    // Waits until a newly started paragraph has enough words before replacing the previous line.
    const shortNewLine: StreamItem[] = [
      userItem("u-1"),
      thoughtItem("t-1", "Checking sidebar spacing\nLet", "loading"),
    ];
    expect(resolveLatestTurnActivity(shortNewLine, null)).toEqual({
      id: "t-1",
      kind: "thought",
      text: "Checking sidebar spacing",
    });

    // Empty/redacted thought falls back cleanly to the most recent command.
    const redacted: StreamItem[] = [
      userItem("u-1"),
      shellToolItem("c-1", "git status", "completed"),
      thoughtItem("t-empty", "   \n  ", "loading"),
    ];
    expect(resolveLatestTurnActivity(redacted, null)).toEqual({
      id: "c-1",
      kind: "command",
      text: "git status",
    });
  });

  it("keeps the trailing window of an unbroken long thought so live reasoning stays visible", () => {
    const longThought = `Investigating ${"very long reasoning text ".repeat(8)}at the active tail`;
    const result = resolveLatestTurnActivity(
      [userItem("u-1"), thoughtItem("t-long", longThought, "loading")],
      null,
    );
    expect(result).not.toBeNull();
    expect(result!.kind).toBe("thought");
    expect(result!.text.length).toBeLessThanOrEqual(110);
    expect(result!.text.startsWith("…")).toBe(true);
    expect(result!.text.endsWith("at the active tail")).toBe(true);
  });

  it("truncates overly long commands cleanly with an ellipsis", () => {
    const longCommand = `grep -rn "${"a".repeat(160)}" src/world/water/`;
    const result = resolveLatestTurnActivity(
      [userItem("u-1"), shellToolItem("c-long", longCommand)],
      null,
    );
    expect(result).not.toBeNull();
    expect(result!.text.length).toBeLessThanOrEqual(110);
    expect(result!.text.endsWith("…")).toBe(true);
  });
});

describe("typewriter state machine", () => {
  it("types in the initial command, rapidly deletes on a new command, and types the next command", () => {
    let state = createInitialTypewriterState({ id: "c-1", text: "git show cc72702aa" }, false);
    expect(state.phase).toBe("typing");
    expect(state.displayed).toBe("");

    let guard = 0;
    while (state.phase !== "idle" && guard < 100) {
      state = stepTypewriterState(state);
      guard += 1;
    }
    expect(state.phase).toBe("idle");
    expect(state.displayed).toBe("git show cc72702aa");

    // New command triggers rapid deletion first, then typing the new text.
    state = syncTypewriterTarget(state, { id: "c-2", text: "npm run typecheck" }, false);
    expect(state.phase).toBe("deleting");
    expect(state.displayed).toBe("git show cc72702aa");

    let sawEmptyBeforeRetype = false;
    guard = 0;
    while (state.phase !== "idle" && guard < 100) {
      state = stepTypewriterState(state);
      if (state.displayed === "" && state.phase === "typing") {
        sawEmptyBeforeRetype = true;
      }
      guard += 1;
    }
    expect(sawEmptyBeforeRetype).toBe(true);
    expect(state.phase).toBe("idle");
    expect(state.displayed).toBe("npm run typecheck");
  });

  it("streams appended tokens on the same thought line without deleting and retyping", () => {
    let state = createInitialTypewriterState(
      { id: "t-1", kind: "thought", text: "Inspecting sidebar" },
      false,
    );
    let guard = 0;
    while (state.phase !== "idle" && guard < 100) {
      state = stepTypewriterState(state);
      guard += 1;
    }
    expect(state.displayed).toBe("Inspecting sidebar");

    state = syncTypewriterTarget(
      state,
      { id: "t-1", kind: "thought", text: "Inspecting sidebar spacing" },
      false,
    );
    expect(state.phase).toBe("typing");
    expect(state.displayed).toBe("Inspecting sidebar");

    guard = 0;
    while (state.phase !== "idle" && guard < 100) {
      state = stepTypewriterState(state);
      guard += 1;
    }
    expect(state.displayed).toBe("Inspecting sidebar spacing");
  });

  it("slides a trailing thought window without deleting when a long thought keeps growing", () => {
    const initial =
      "Checking layout constraints across desktop and mobile viewports before updating sidebar spacing";
    let state = createInitialTypewriterState({ id: "t-1", kind: "thought", text: initial }, false);
    let guard = 0;
    while (state.phase !== "idle" && guard < 200) {
      state = stepTypewriterState(state);
      guard += 1;
    }
    expect(state.displayed).toBe(initial);

    const shifted =
      "…layout constraints across desktop and mobile viewports before updating sidebar spacing cleanly";
    state = syncTypewriterTarget(state, { id: "t-1", kind: "thought", text: shifted }, false);
    expect(state.phase).toBe("typing");
    expect(state.displayed).toBe(
      "…layout constraints across desktop and mobile viewports before updating sidebar spacing",
    );

    guard = 0;
    while (state.phase !== "idle" && guard < 100) {
      state = stepTypewriterState(state);
      guard += 1;
    }
    expect(state.displayed).toBe(shifted);
  });

  it("snaps immediately without animation when reduced motion is enabled", () => {
    const initial = createInitialTypewriterState({ id: "c-1", text: "git status" }, true);
    expect(initial).toEqual({
      phase: "idle",
      displayed: "git status",
      displayedKind: "command",
      targetId: "c-1",
      targetKind: "command",
      targetText: "git status",
    });

    const updated = syncTypewriterTarget(
      initial,
      { id: "t-2", kind: "thought", text: "Checking layout" },
      true,
    );
    expect(updated).toEqual({
      phase: "idle",
      displayed: "Checking layout",
      displayedKind: "thought",
      targetId: "t-2",
      targetKind: "thought",
      targetText: "Checking layout",
    });
  });
});
