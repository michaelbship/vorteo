import type { StreamItem } from "@/types/stream";

const OWNER_COMMAND_CALL_ID_PREFIX = "paseo-owner-command:";

/**
 * A line the owner starts with "!" is a shell command for the daemon to run, not a message.
 * Only the composer makes this reading; the daemon never looks for a "!" in message text.
 * Returns the command, or null when the line is an ordinary message.
 */
export function resolveOwnerCommand(input: {
  text: string;
  hasAttachments: boolean;
  /** The daemon offers owner commands and this composer belongs to an existing thread. */
  supported: boolean;
}): string | null {
  if (!input.supported || input.hasAttachments) return null;
  const trimmed = input.text.trim();
  if (!trimmed.startsWith("!")) return null;
  const command = trimmed.slice(1).trim();
  return command.length > 0 ? command : null;
}

/** The owner command still running in a thread, by the ID the daemon stops it with. */
export function findRunningOwnerCommandId(items: readonly StreamItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind !== "tool_call" || item.payload.source !== "agent") continue;
    const { callId, name, status } = item.payload.data;
    if (name !== "owner_command" || !callId.startsWith(OWNER_COMMAND_CALL_ID_PREFIX)) continue;
    return status === "running" ? callId.slice(OWNER_COMMAND_CALL_ID_PREFIX.length) : null;
  }
  return null;
}
