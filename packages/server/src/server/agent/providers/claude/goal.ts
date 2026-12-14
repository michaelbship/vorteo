import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";

/**
 * The goal a Claude Code session is working toward, set with its own `/goal` command.
 *
 * Claude Code keeps the goal in the session transcript as `goal_status` attachment entries and
 * decides from the last one when it resumes: the goal is active unless that entry says it was
 * met or failed, or names no condition. So a goal travels with a copied transcript and is absent
 * from a new session. The layout is undocumented. Null when no goal is active, or when the
 * session has no transcript yet; a transcript that cannot be read is an error, not "no goal".
 */
export async function readClaudeGoal(
  transcript: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const stats = await stat(transcript).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  // A read that ran out of time has not found out whether a goal is set.
  signal?.throwIfAborted();
  if (!stats) return null;
  // A pipe or device in the transcript's place would block the read.
  if (!stats.isFile()) throw new Error("The Claude transcript is not a regular file");
  let last: Record<string, unknown> | null = null;
  const lines = createInterface({
    input: createReadStream(transcript, { encoding: "utf8", signal }),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (line.includes('"goal_status"')) last = goalStatus(line) ?? last;
  }
  if (!last || last.met === true || last.failed === true) return null;
  return typeof last.condition === "string" && last.condition.trim() ? last.condition : null;
}

/** The `goal_status` attachment of a transcript line; null for a line that only mentions one. */
function goalStatus(line: string): Record<string, unknown> | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (typeof entry !== "object" || entry === null) return null;
  // Claude Code reads a goal only from attachment records, whatever else nests one.
  if ((entry as Record<string, unknown>).type !== "attachment") return null;
  const attachment: unknown = (entry as Record<string, unknown>).attachment;
  if (typeof attachment !== "object" || attachment === null) return null;
  const status = attachment as Record<string, unknown>;
  return status.type === "goal_status" ? status : null;
}
