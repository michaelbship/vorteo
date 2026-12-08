import type { ConversationSettingsReading } from "../../agent-sdk-types.js";
import {
  LEVEL_ID,
  asRecord,
  modelIds,
  parseRecord,
  sessionToken,
  settingsReading,
} from "../session-file-settings.js";

// Claude Code names sessions with UUIDs. Anything else could step out of the projects folder.
export const CLAUDE_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Claude Code writes this model on replies it makes up for errors.
const SYNTHETIC_MODEL = "<synthetic>";

/**
 * The last main-thread reply's model and effort in a Claude Code transcript.
 *
 * Field names, as Claude Code 2.1.330 writes them on each main-thread reply: `message.model` (the
 * model the reply ran on), `requestedModel` (the model Claude Code asked for), and `effort` and
 * `perTurnEffort` (the reasoning level). Nothing in this repository documents them; they were
 * read from invented conversations that Claude Code 2.1.330 recorded on the development Mac for
 * the import fixtures, in December 2026. Older versions record only `message.model`, so their
 * level reads as unknown. The requested model comes first because it is the more specific id
 * when they differ, such as a long-context variant. Sub-agent (sidechain) replies and synthetic
 * replies say nothing about the conversation's own settings.
 */
export function lastClaudeReplySettings(
  lines: readonly string[],
): ConversationSettingsReading | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const entry = parseRecord(lines[index] ?? "");
    if (entry?.type !== "assistant" || entry.isSidechain === true) continue;
    const message = asRecord(entry.message);
    if (message?.model === SYNTHETIC_MODEL) continue;
    const ids = modelIds([entry.requestedModel, message?.model]);
    if (ids.length === 0) continue;
    const level =
      sessionToken(entry.perTurnEffort, LEVEL_ID) ?? sessionToken(entry.effort, LEVEL_ID);
    return settingsReading(ids, level);
  }
  return null;
}
