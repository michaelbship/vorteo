export const SYSTEM_ERROR_ROW_PREFIX = "[System Error]";
export const SYSTEM_ERROR_ROW_ID_PREFIX = "system-error-";

export function isSystemErrorRow({
  text,
  messageId,
}: {
  text: string;
  messageId?: string;
}): boolean {
  // Replayed quota stops can carry a provider ID. Other identified provider chunks can quote the marker.
  return (
    messageId?.startsWith(SYSTEM_ERROR_ROW_ID_PREFIX) ||
    (text.startsWith(SYSTEM_ERROR_ROW_PREFIX) &&
      (messageId === undefined || /\bcode: quota_exhausted\b/.test(text)))
  );
}
