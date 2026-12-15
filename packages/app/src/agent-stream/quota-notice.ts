const SYSTEM_ERROR_ROW_PREFIX = "[System Error]";
const SYSTEM_ERROR_ROW_ID_PREFIX = "system-error-";

export function isQuotaExhaustionMessage(message: string): boolean {
  return message.startsWith(SYSTEM_ERROR_ROW_PREFIX) && /\bcode: quota_exhausted\b/.test(message);
}

export function isSystemErrorRow({
  text,
  messageId,
}: {
  text: string;
  messageId?: string;
}): boolean {
  // An identified provider reply can quote the marker at the start of a chunk.
  return (
    messageId?.startsWith(SYSTEM_ERROR_ROW_ID_PREFIX) ||
    (messageId === undefined && text.startsWith(SYSTEM_ERROR_ROW_PREFIX)) ||
    isQuotaExhaustionMessage(text)
  );
}
