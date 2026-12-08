import { join } from "node:path";

import type { ConversationSettingsReading } from "../agent-sdk-types.js";
import {
  LEVEL_ID,
  asRecord,
  folderNames,
  modelIds,
  parseRecord,
  sessionToken,
  settingsReading,
} from "./session-file-settings.js";

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The last turn's model and effort in a Codex rollout. Each turn starts with a turn context
 * naming its model and, when one was set, its effort. An older turn's effort is not reused.
 */
export function lastCodexTurnSettings(
  lines: readonly string[],
): ConversationSettingsReading | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const entry = parseRecord(lines[index] ?? "");
    if (entry?.type !== "turn_context") continue;
    const payload = asRecord(entry.payload);
    return settingsReading(modelIds([payload?.model]), sessionToken(payload?.effort, LEVEL_ID));
  }
  return null;
}

const twoDigits = (value: number) => String(value).padStart(2, "0");

/**
 * The dated folders a UUIDv7 thread id points to. Its first 48 bits are the creation time in
 * milliseconds, and Codex files a rollout under its local creation day; the days either side
 * cover a time-zone change since then.
 */
function creationFolders(sessions: string, threadId: string): string[] {
  if (threadId[14] !== "7") return [];
  const created = Number.parseInt(threadId.slice(0, 8) + threadId.slice(9, 13), 16);
  return [0, -1, 1].map((offset) => {
    const day = new Date(created + offset * DAY_MS);
    const month = twoDigits(day.getMonth() + 1);
    return join(sessions, String(day.getFullYear()), month, twoDigits(day.getDate()));
  });
}

/** sessions/YYYY/MM/DD folders, newest first. */
async function datedFolders(sessions: string): Promise<string[]> {
  const numbered = async (folder: string) =>
    (await folderNames(folder))
      .filter((name) => /^\d+$/.test(name))
      .sort((a, b) => Number(b) - Number(a))
      .map((name) => join(folder, name));
  const days: string[] = [];
  for (const year of await numbered(sessions)) {
    for (const month of await numbered(year)) days.push(...(await numbered(month)));
  }
  return days;
}

/**
 * A Codex thread's rollout file: the folders its id dates first, then every dated folder, then
 * archived rollouts. Only a thread id can name a file.
 */
export async function findCodexRollout(home: string, threadId: string): Promise<string | null> {
  if (!THREAD_ID.test(threadId)) return null;
  const suffix = `-${threadId}.jsonl`;
  const sessions = join(home, "sessions");
  const inFolder = async (folder: string) => {
    const name = (await folderNames(folder)).find(
      (entry) => entry.startsWith("rollout-") && entry.endsWith(suffix),
    );
    return name ? join(folder, name) : null;
  };
  for (const folder of creationFolders(sessions, threadId)) {
    const found = await inFolder(folder);
    if (found) return found;
  }
  for (const folder of [...(await datedFolders(sessions)), join(home, "archived_sessions")]) {
    const found = await inFolder(folder);
    if (found) return found;
  }
  return null;
}
