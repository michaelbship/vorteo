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
      text: "npm run typecheck",
    });

    const head: StreamItem[] = [
      readToolItem("c-read", "/repo/src/world/water/surface.ts", "running"),
    ];
    expect(resolveLatestTurnActivity(items, head, "/repo")).toEqual({
      id: "c-read",
      text: "Read src/world/water/surface.ts",
    });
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

  it("snaps immediately without animation when reduced motion is enabled", () => {
    const initial = createInitialTypewriterState({ id: "c-1", text: "git status" }, true);
    expect(initial).toEqual({
      phase: "idle",
      displayed: "git status",
      targetId: "c-1",
      targetText: "git status",
    });

    const updated = syncTypewriterTarget(initial, { id: "c-2", text: "npm test" }, true);
    expect(updated).toEqual({
      phase: "idle",
      displayed: "npm test",
      targetId: "c-2",
      targetText: "npm test",
    });
  });
});
