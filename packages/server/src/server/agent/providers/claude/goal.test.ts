import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readClaudeGoal } from "./goal.js";

// The entries Claude Code writes for `/goal`, a stop-hook check and `/goal clear`.
const status = (fields: Record<string, unknown>) =>
  `${JSON.stringify({ type: "attachment", attachment: { type: "goal_status", ...fields } })}\n`;
const SET = status({ met: false, sentinel: true, condition: "the build passes" });
const CHECKED = status({ met: false, condition: "the build passes", reason: "tests fail" });
const TALK = `${JSON.stringify({ type: "user", message: { content: 'I typed "goal_status"' } })}\n`;

test("a session's goal is what its last goal entry says, as Claude Code reads it on resume", async () => {
  const folder = await mkdtemp(join(tmpdir(), "paseo-claude-goal-"));
  const transcript = join(folder, "session.jsonl");
  try {
    for (const [entries, goal] of [
      [TALK, null],
      [SET + TALK, "the build passes"],
      [SET + CHECKED, "the build passes"],
      [SET + status({ met: true, sentinel: true, condition: "the build passes" }), null],
      [SET + status({ failed: true, condition: "the build passes" }), null],
      // Claude Code restores nothing from a last entry that names no condition.
      [SET + status({ met: false }), null],
      [SET + "not json goal_status\n", "the build passes"],
      // Claude Code ignores a goal status nested in a record that is not an attachment.
      [
        SET +
          `${JSON.stringify({ type: "user", attachment: { type: "goal_status", met: true, condition: "the build passes" } })}\n`,
        "the build passes",
      ],
    ] as const) {
      await writeFile(transcript, entries);
      expect(await readClaudeGoal(transcript)).toBe(goal);
    }
    // A session with no transcript yet has no goal; anything else in its place is an error,
    // so a switch says the goal could not be checked instead of that there was none.
    expect(await readClaudeGoal(join(folder, "missing.jsonl"))).toBeNull();
    // A read that ran out of time has not checked, even when no transcript turned up.
    await expect(
      readClaudeGoal(join(folder, "missing.jsonl"), AbortSignal.abort()),
    ).rejects.toThrow();
    await mkdir(join(folder, "folder.jsonl"));
    await expect(readClaudeGoal(join(folder, "folder.jsonl"))).rejects.toThrow();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
