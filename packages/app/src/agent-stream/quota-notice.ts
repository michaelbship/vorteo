/**
 * The daemon records a failed turn as an assistant row starting with this marker, as in
 * "[System Error] You've hit your limit … code: quota_exhausted".
 */
const SYSTEM_ERROR_ROW_PREFIX = "[System Error]";

/** A row the daemon wrote for a failed turn. It is never part of the reply before it. */
export function isSystemErrorRow(message: string): boolean {
  return message.startsWith(SYSTEM_ERROR_ROW_PREFIX);
}

export function isQuotaExhaustionMessage(message: string): boolean {
  return isSystemErrorRow(message) && /\bcode: quota_exhausted\b/.test(message);
}
