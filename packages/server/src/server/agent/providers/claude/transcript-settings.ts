import type { ConversationSettingsReading } from "../../agent-sdk-types.js";
import {
  LEVEL_ID,
  MODEL_ID,
  type SessionRecord,
  asRecord,
  modelIds,
  parseRecord,
  sessionToken,
  settingsReading,
} from "../session-file-settings.js";
import { normalizeClaudeRuntimeModelId } from "./models.js";

// Claude Code names sessions with UUIDs. Anything else could step out of the projects folder.
export const CLAUDE_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Claude Code writes this model on replies it makes up for errors.
const SYNTHETIC_MODEL = "<synthetic>";

// Read the most specific model ID Claude recorded. Older replies can omit the reasoning effort.
export function lastClaudeReplySettings(
  lines: readonly string[],
): ConversationSettingsReading | null {
  const reply = lastClaudeReply(lines);
  if (!reply) return null;
  const level =
    sessionToken(reply.entry.perTurnEffort, LEVEL_ID) ?? sessionToken(reply.entry.effort, LEVEL_ID);
  return settingsReading(reply.ids, level);
}

/** The last main-thread, non-synthetic reply that names a valid model, and the ids it names. */
export function lastClaudeReply(
  lines: readonly string[],
): { entry: SessionRecord; model: string | undefined; ids: string[] } | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const entry = parseRecord(lines[index] ?? "");
    if (entry?.type !== "assistant" || entry.isSidechain === true) continue;
    const message = asRecord(entry.message);
    if (message?.model === SYNTHETIC_MODEL) continue;
    const rawIds = modelIds([entry.requestedModel, message?.model]);
    const ids = modelIds(rawIds.flatMap((id) => [id, normalizeClaudeRuntimeModelId(id)]));
    if (ids.length === 0) continue;
    return { entry, model: sessionToken(message?.model, MODEL_ID), ids };
  }
  return null;
}
