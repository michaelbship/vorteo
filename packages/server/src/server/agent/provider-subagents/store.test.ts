import { describe, expect, test } from "vitest";
import { ProviderSubagentStore } from "./store.js";

describe("ProviderSubagentStore", () => {
  test("keeps provider children and their timelines scoped to the parent agent", () => {
    const subagents = new ProviderSubagentStore();

    subagents.apply("parent-a", "codex", {
      type: "upsert",
      id: "child-1",
      title: "Explore",
      cwd: "/workspace/child",
      status: "running",
      timestamp: "2026-07-12T10:00:00.000Z",
    });
    subagents.apply("parent-a", "codex", {
      type: "timeline",
      id: "child-1",
      item: { type: "assistant_message", text: "Found it." },
      timestamp: "2026-07-12T10:00:01.000Z",
    });
    subagents.apply("parent-a", "codex", {
      type: "upsert",
      id: "child-1",
      status: "completed",
      timestamp: "2026-07-12T10:00:02.000Z",
    });
    subagents.apply("parent-b", "claude", {
      type: "upsert",
      id: "child-1",
      title: "Review",
      status: "running",
      timestamp: "2026-07-12T10:00:03.000Z",
    });

    expect(subagents.list("parent-a")).toEqual([
      expect.objectContaining({
        id: "child-1",
        parentAgentId: "parent-a",
        provider: "codex",
        title: "Explore",
        cwd: "/workspace/child",
        status: "completed",
        createdAt: "2026-07-12T10:00:00.000Z",
        updatedAt: "2026-07-12T10:00:02.000Z",
      }),
    ]);
    expect(subagents.fetchTimeline("parent-a", "child-1").rows).toMatchObject([
      {
        seq: 1,
        timestamp: "2026-07-12T10:00:01.000Z",
        item: { type: "assistant_message", text: "Found it." },
      },
    ]);
    expect(subagents.list("parent-b")[0]).toMatchObject({ provider: "claude", title: "Review" });
    expect(subagents.deleteParent("parent-a")).toEqual([
      { type: "remove", parentAgentId: "parent-a", subagentId: "child-1" },
    ]);
    expect(subagents.list("parent-a")).toEqual([]);
    expect(subagents.list("parent-b")).toHaveLength(1);
  });

  test("limits oversized provider child tool output before storage", () => {
    const subagents = new ProviderSubagentStore();
    const output = "x".repeat(70 * 1024);
    const update = subagents.apply("parent-a", "opencode", {
      type: "timeline",
      id: "child-1",
      item: {
        type: "tool_call",
        callId: "call-1",
        name: "shell",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "print", output },
      },
    });

    expect(update.type).toBe("timeline");
    const [row] = subagents.fetchTimeline("parent-a", "child-1").rows;
    expect(row?.item).toMatchObject({
      type: "tool_call",
      detail: { type: "shell", output: expect.stringMatching(/^x+…\[truncated \d+\.\d KB\]$/) },
    });
  });

  test("pages provider history on projected item boundaries", () => {
    const subagents = new ProviderSubagentStore();
    for (let index = 0; index < 101; index += 1) {
      subagents.apply("parent-a", "opencode", {
        type: "timeline",
        id: "child-1",
        item: { type: "assistant_message", text: String(index) },
      });
    }

    const page = subagents.fetchTimeline("parent-a", "child-1", {
      direction: "tail",
      limit: 1,
    });
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]?.seqStart).toBe(1);
    expect(page.rows[0]?.item).toMatchObject({
      text: Array.from({ length: 101 }, (_, i) => String(i)).join(""),
    });
    expect(page.rows.at(-1)?.seq).toBe(101);
    expect(page.hasOlder).toBe(false);
  });

  test("tracks O(1) active top-level subagent counts across lifecycle transitions and deleteParent", () => {
    const subagents = new ProviderSubagentStore();
    expect(subagents.countActiveTopLevel("parent-a")).toBe(0);

    subagents.apply("parent-a", "codex", {
      type: "upsert",
      id: "top-1",
      status: "running",
    });
    expect(subagents.countActiveTopLevel("parent-a")).toBe(1);

    // Nested child under top-1 does not increment top-level count.
    subagents.apply("parent-a", "codex", {
      type: "upsert",
      id: "nested-1",
      parentSubagentId: "top-1",
      status: "running",
    });
    expect(subagents.countActiveTopLevel("parent-a")).toBe(1);

    // Second top-level running child increments count; another parent is tracked independently.
    subagents.apply("parent-a", "codex", {
      type: "upsert",
      id: "top-2",
      status: "running",
    });
    subagents.apply("parent-b", "claude", {
      type: "upsert",
      id: "top-b",
      status: "running",
    });
    expect(subagents.countActiveTopLevel("parent-a")).toBe(2);
    expect(subagents.countActiveTopLevel("parent-b")).toBe(1);

    // Completing top-1 decrements count; a presentation-only upsert preserves completed status.
    subagents.apply("parent-a", "codex", {
      type: "upsert",
      id: "top-1",
      status: "completed",
    });
    subagents.apply("parent-a", "codex", {
      type: "upsert",
      id: "top-1",
      title: "Finished",
    });
    expect(subagents.countActiveTopLevel("parent-a")).toBe(1);

    // Removing active top-2 drops count to 0.
    subagents.apply("parent-a", "codex", {
      type: "remove",
      id: "top-2",
    });
    expect(subagents.countActiveTopLevel("parent-a")).toBe(0);

    // Deleting parent-b clears its counter without affecting parent-a.
    subagents.apply("parent-a", "codex", {
      type: "upsert",
      id: "top-3",
      status: "running",
    });
    expect(subagents.countActiveTopLevel("parent-a")).toBe(1);
    subagents.deleteParent("parent-b");
    expect(subagents.countActiveTopLevel("parent-b")).toBe(0);
    expect(subagents.countActiveTopLevel("parent-a")).toBe(1);
  });
});
