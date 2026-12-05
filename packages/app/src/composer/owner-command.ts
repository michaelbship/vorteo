import type { StreamItem } from "@/types/stream";

const OWNER_COMMAND_CALL_ID_PREFIX = "paseo-owner-command:";

export type OwnerCommandDecision =
  | { action: "message" }
  /** Run now: one line, typed by the owner as a command, sent with the send action. */
  | { action: "run"; command: string }
  /** Ask first, showing this exact text with the machine and account it would run on. */
  | { action: "confirm"; command: string };

/**
 * Text the owner starts with "!" is a shell command for the daemon to run, not a message.
 * Only the composer makes this reading; the daemon never looks for a "!" in message text.
 *
 * A command runs on the thread's server as the owner's account, so it runs unasked only when
 * the owner typed it as a command: a "!" typed first, one line, sent with the send action.
 * Pasted, dictated or restored text, several lines and the queue gesture ask first. A leading
 * space, or markdown for an image, keeps the text a message.
 */
export function decideOwnerCommand(input: {
  text: string;
  hasAttachments: boolean;
  /** The daemon offers owner commands and this composer belongs to an existing thread. */
  supported: boolean;
  /** The owner typed the opening "!" and everything after it into the message box. */
  typed: boolean;
  /** The queue gesture holds a message for later; a command cannot wait there. */
  gesture: "send" | "queue";
}): OwnerCommandDecision {
  const { text } = input;
  if (!input.supported || input.hasAttachments) return { action: "message" };
  if (!text.startsWith("!") || text.startsWith("![")) return { action: "message" };
  const command = text.slice(1).trim();
  if (command.length === 0) return { action: "message" };
  const single = !/[\r\n]/.test(command);
  return input.typed && single && input.gesture === "send"
    ? { action: "run", command }
    : { action: "confirm", command };
}

export interface OwnerCommandIntent {
  text: string;
  typed: boolean;
}

/**
 * Follows the message box's text to know whether the owner typed a command. Typing a "!" into
 * the box starts one; it stays typed while the owner keeps editing after that "!". Text the
 * box is given instead (a restored draft, dictation, a completion) is not typed, and neither
 * is text pasted whole or a "!" put in front of text that was already there.
 */
export function trackOwnerCommandIntent(
  previous: OwnerCommandIntent,
  text: string,
  source: "typed" | "replaced",
): OwnerCommandIntent {
  if (text === previous.text) return previous;
  if (source !== "typed") return { text, typed: false };
  if (text === "!") return { text, typed: true };
  return { text, typed: previous.typed && text.startsWith("!") };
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
