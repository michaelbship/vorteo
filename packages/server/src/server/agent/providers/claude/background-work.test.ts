import { readFileSync } from "node:fs";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";

import { ClaudeBackgroundWork } from "./background-work.js";

// A real Claude Code 2.1.330 session, recorded on the wire: a background command that exits
// cleanly, a foreground command, a monitor, a background command that fails, and one left running.
interface Recorded {
  scenario: string;
  message: Record<string, unknown>;
}
const recorded = (
  JSON.parse(
    readFileSync(new URL("./test-fixtures/background-work-wire.json", import.meta.url), "utf8"),
  ) as { messages: Recorded[] }
).messages;

const NOW = new Date("2026-12-05T08:00:00.000Z");

/** Feeds messages the way the provider does: tool calls land in a cache the source can query. */
function replay(source: ClaudeBackgroundWork, tools: Map<string, unknown>, messages: Recorded[]) {
  let latest = source.list();
  for (const { message } of messages) {
    if (message.type === "assistant") {
      const content = (message.message as { content: Array<{ id: string }> }).content;
      for (const block of content) tools.set(block.id, block);
      continue;
    }
    latest = source.observe(message as unknown as SDKMessage) ?? latest;
  }
  return latest;
}

function createSource() {
  const tools = new Map<string, unknown>();
  const source = new ClaudeBackgroundWork({
    getToolCall: (id) => (tools.get(id) as { name?: string; input?: unknown }) ?? null,
    now: () => NOW,
  });
  return { source, tools };
}

function system(subtype: string, fields: Record<string, unknown>): SDKMessage {
  return { type: "system", subtype, ...fields } as unknown as SDKMessage;
}

describe("ClaudeBackgroundWork", () => {
  it("follows a recorded session: commands that end, a monitor, and nothing for foreground calls", () => {
    const { source, tools } = createSource();

    const items = replay(source, tools, recorded);

    expect(
      items.map(({ id, kind, status, title, detail, summary }) => ({
        id,
        kind,
        status,
        title,
        detail,
        summary,
      })),
    ).toEqual([
      {
        id: "bn8yezjn3",
        kind: "command",
        status: "completed",
        title: "Run sleep 8 then echo capture-done in background",
        detail: "sleep 8; echo capture-done",
        summary:
          'Background command "Run sleep 8 then echo capture-done in background" completed (exit code 0)',
      },
      {
        // A monitor announces itself as `local_bash` too; only its tool call tells them apart.
        id: "bi823s5m0",
        kind: "monitor",
        status: "completed",
        title: "Tick counter over 3 iterations",
        detail: "for i in 1 2 3; do echo tick-$i; sleep 4; done",
        summary: 'Monitor "Tick counter over 3 iterations" stream ended',
      },
      {
        id: "b12bkor0e",
        kind: "command",
        status: "failed",
        title: "Sleep 3 seconds then exit with code 7",
        detail: "sleep 3; exit 7",
        summary:
          'Background command "Sleep 3 seconds then exit with code 7" failed with exit code 7',
      },
      {
        id: "bf0j73r2o",
        kind: "command",
        status: "running",
        title: "Sleep 600 seconds in background",
        detail: "sleep 600",
        summary: null,
      },
    ]);
    expect(items[0]).toMatchObject({
      toolCallId: "toolu_01XMSY9THccgWf3BSpPUms42",
      startedAt: NOW.toISOString(),
      endedAt: new Date(1796460102373).toISOString(),
    });
  });

  it("marks what was still running as lost when the runtime goes away", () => {
    const { source, tools } = createSource();
    replay(source, tools, recorded);

    const items = source.loseRunning();

    expect(items?.map(({ id, status }) => [id, status])).toEqual([
      ["bn8yezjn3", "completed"],
      ["bi823s5m0", "completed"],
      ["b12bkor0e", "failed"],
      ["bf0j73r2o", "lost"],
    ]);
    expect(items?.at(-1)?.endedAt).toBe(NOW.toISOString());
    // Nothing left to lose, so nothing to report.
    expect(source.loseRunning()).toBeNull();
  });

  it("keeps one row per task when announcements repeat", () => {
    const { source, tools } = createSource();
    const twice = recorded.flatMap((entry) => [entry, entry]);

    const items = replay(source, tools, twice);

    expect(items.map(({ id, status }) => [id, status])).toEqual([
      ["bn8yezjn3", "completed"],
      ["bi823s5m0", "completed"],
      ["b12bkor0e", "failed"],
      ["bf0j73r2o", "running"],
    ]);
    // A repeat of the last announcement changes nothing, so it reports nothing.
    expect(source.observe(recorded.at(-1)!.message as unknown as SDKMessage)).toBeNull();
  });

  it("settles on the right outcome when announcements arrive out of order", () => {
    const { source } = createSource();
    const roster = (ids: string[]) =>
      system("background_tasks_changed", {
        tasks: ids.map((id) => ({
          task_id: id,
          task_type: "local_bash",
          description: `task ${id}`,
        })),
      });
    const notification = (id: string, status: string) =>
      system("task_notification", { task_id: id, status, summary: `${id} ${status}` });

    // The live list arrives before the announcement, and is the only word about the task so far.
    expect(source.observe(roster(["early"]))?.map(({ id, status }) => [id, status])).toEqual([
      ["early", "running"],
    ]);

    // The task leaves the live list before its outcome arrives: it is not running any more, and
    // the outcome that follows is the final word.
    expect(source.observe(roster([]))?.[0]).toMatchObject({ id: "early", status: "completed" });
    expect(source.observe(notification("early", "failed"))?.[0]).toMatchObject({
      id: "early",
      status: "failed",
      summary: "early failed",
    });

    // A late announcement for a task that already ended fills in detail without reviving it.
    const late = source.observe(
      system("task_started", {
        task_id: "early",
        tool_use_id: "toolu_late",
        description: "Late announcement",
        task_type: "local_bash",
        is_backgrounded: true,
      }),
    );
    expect(late?.[0]).toMatchObject({ id: "early", status: "failed", title: "Late announcement" });

    // An outcome for a task that was never announced has nothing to attach to.
    expect(source.observe(notification("unknown", "completed"))).toBeNull();
    expect(source.list()).toHaveLength(1);
  });

  it("lists a foreground command only once it moves to the background, and never a subagent", () => {
    const { source } = createSource();
    const started = (id: string, fields: Record<string, unknown>) =>
      system("task_started", {
        task_id: id,
        tool_use_id: `toolu_${id}`,
        description: id,
        ...fields,
      });

    expect(
      source.observe(started("fg", { task_type: "local_bash", is_backgrounded: false })),
    ).toBeNull();
    expect(
      source.observe(started("agent", { task_type: "local_agent", is_backgrounded: true })),
    ).toBeNull();
    expect(
      source.observe(
        system("background_tasks_changed", {
          tasks: [{ task_id: "agent", task_type: "local_agent", description: "agent" }],
        }),
      ),
    ).toBeNull();

    const moved = source.observe(
      system("task_updated", { task_id: "fg", patch: { is_backgrounded: true } }),
    );

    expect(moved?.map(({ id, status }) => [id, status])).toEqual([["fg", "running"]]);
    expect(
      source.observe(system("task_updated", { task_id: "fg", patch: { status: "killed" } }))?.[0],
    ).toMatchObject({ id: "fg", status: "stopped" });
  });
});
