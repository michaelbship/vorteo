import type { AgentTimelineItem } from "../agent-sdk-types.js";
import { isSystemInjectedEnvelope } from "../agent-prompt.js";

// Matches the reviewed successor handoff so both carry the same bounded context.
const MAX_MESSAGES = 30;
const MAX_CHARACTERS = 50_000;

/** Uses recorded text only; an exhausted account is never asked to summarize itself. */
export function readRecordedContext(items: readonly AgentTimelineItem[]): string {
  const messages = items.flatMap((item) => {
    if (item.type === "assistant_message") return [`assistant_message:\n${item.text}`];
    if (item.type === "user_message" && !isSystemInjectedEnvelope(item.text))
      return [`user_message:\n${item.text}`];
    return [];
  });
  return messages.slice(-MAX_MESSAGES).join("\n\n").slice(-MAX_CHARACTERS);
}

const INSTRUCTIONS_OPENING = "This thread moved from ";
const INSTRUCTIONS_END =
  ", and you are continuing it in a new session. " +
  "Attachments, tool results and provider-private state from the earlier session were not carried over. " +
  "The thread's goal, checklist, journal and open questions remain available through Vorteo tools. " +
  "Review the working tree before changing anything, and ask for missing context when necessary.";
const CONTEXT_OPENING =
  ` The recorded context below holds up to ${MAX_MESSAGES} recent messages from the earlier session.\n\n` +
  "<recorded-context>\n";
const CONTEXT_END = "\n</recorded-context>";

/** Find a recognizable generated handoff at the end of the system prompt. */
function carriedInstructionsStart(prompt: string): number {
  let end = prompt.indexOf(INSTRUCTIONS_END);
  while (end >= 0) {
    const tail = prompt.slice(end + INSTRUCTIONS_END.length);
    if (!tail || (tail.startsWith(CONTEXT_OPENING) && tail.endsWith(CONTEXT_END))) {
      const separator = prompt.lastIndexOf(`\n\n${INSTRUCTIONS_OPENING}`, end);
      const opening = separator < 0 ? 0 : separator + 2;
      if (prompt.startsWith(INSTRUCTIONS_OPENING, opening)) return opening;
    }
    end = prompt.indexOf(INSTRUCTIONS_END, end + INSTRUCTIONS_END.length);
  }
  return -1;
}

/** A native carry retains the earlier handoff, which is absent from the native history. */
export function readCarriedInstructions(prompt: string | undefined): string | undefined {
  if (!prompt) return undefined;
  const start = carriedInstructionsStart(prompt);
  return start < 0 ? undefined : prompt.slice(start);
}

/** A new session replaces the earlier handoff and keeps the standing instructions. */
export function withoutRecordedContext(prompt: string | undefined): string | undefined {
  if (!prompt) return prompt;
  const start = carriedInstructionsStart(prompt);
  return start < 0 ? prompt : prompt.slice(0, Math.max(0, start - 2)) || undefined;
}

export interface SwitchInstructionsInput {
  from: string;
  to: string;
  context: string;
}

/**
 * Carried as session instructions rather than a prompt, so switching starts no
 * turn and the context stays out of the visible conversation.
 */
export function formatSwitchInstructions({ from, to, context }: SwitchInstructionsInput): string {
  const intro = `${INSTRUCTIONS_OPENING}${from} to ${to}${INSTRUCTIONS_END}`;
  return context ? `${intro}${CONTEXT_OPENING}${context}${CONTEXT_END}` : intro;
}
