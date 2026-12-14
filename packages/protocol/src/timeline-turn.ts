const TASK_NOTIFICATION_SOURCES = new Set([
  "claude_task_notification",
  "task_notification",
  "background_task_notification",
]);

function isTaskNotificationTrigger(item: {
  name?: string;
  metadata?: Record<string, unknown>;
}): boolean {
  if (item.name !== "task_notification" || item.metadata?.synthetic !== true) return false;
  return (
    typeof item.metadata.source === "string" && TASK_NOTIFICATION_SOURCES.has(item.metadata.source)
  );
}

/** Canonical run identity wins over trigger-shaped rows steered into that run. */
export function continuesTimelineTurn(
  previousTurnId: string | undefined,
  nextTurnId: string | undefined,
  nextIsTrigger: boolean,
): boolean {
  if (previousTurnId !== undefined && nextTurnId !== undefined) {
    return previousTurnId === nextTurnId;
  }
  // Missing IDs cannot recover historical batching or steering. Each visible
  // trigger deterministically starts a turn in both paging and presentation.
  return !nextIsTrigger;
}

export function isTimelineTurnTrigger(item: {
  type: string;
  name?: string;
  agentMessage?: unknown;
  metadata?: Record<string, unknown>;
}): boolean {
  return (
    item.type === "user_message" ||
    (item.type === "tool_call" &&
      (item.agentMessage !== undefined ||
        item.name === "heartbeat" ||
        isTaskNotificationTrigger(item)))
  );
}

interface AssistantText {
  text: string;
  messageId?: string;
  model?: string;
  turnId?: string;
}

/** Command handlers and the daemon also store errors as anonymous assistant text. */
export function isAnonymousAssistantError(item: AssistantText, turnId = item.turnId): boolean {
  return (
    turnId === undefined &&
    item.messageId === undefined &&
    item.model === undefined &&
    (item.text.startsWith("[Error] ") || item.text.startsWith("[System Error] "))
  );
}

/** Check the raw rows before joining text. A merged notice would inherit the reply's identity. */
export function canCombineAssistantText(
  left: AssistantText,
  right: AssistantText,
  leftTurnId = left.turnId,
  rightTurnId = right.turnId,
): boolean {
  return (
    !(leftTurnId && rightTurnId && leftTurnId !== rightTurnId) &&
    !(left.messageId && right.messageId && left.messageId !== right.messageId) &&
    !(left.model && right.model && left.model !== right.model) &&
    !isAnonymousAssistantError(left, leftTurnId) &&
    !isAnonymousAssistantError(right, rightTurnId)
  );
}
