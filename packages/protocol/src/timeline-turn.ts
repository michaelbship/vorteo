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
