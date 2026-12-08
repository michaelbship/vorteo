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
 * the owner typed it as a command: a "!" typed first, one line, key by key, sent with the send
 * action. Pasted, dictated or restored text, several lines, characters that cannot be seen and
 * the queue gesture ask first. A leading space, or markdown for an image, keeps the text a
 * message.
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
  const plain = showHiddenCharacters(command) === command;
  return input.typed && single && plain && input.gesture === "send"
    ? { action: "run", command }
    : { action: "confirm", command };
}

/**
 * The input trims the text it submits. The decision is made on the text as it stands in the
 * box, so a leading space keeps it a message. Text that never stood in the box, such as a
 * dictated send, is judged as submitted.
 */
export function ownerCommandSubmission(boxText: string, submitted: string): string {
  return boxText.trim() === submitted.trim() ? boxText : submitted;
}

// Controls, format characters and separators other than the plain space, by Unicode category;
// the other code points Unicode marks default-ignorable (fillers, variation selectors, tags);
// and the blank Braille pattern, which passes for a space. They draw nothing, reorder what is
// drawn, or look blank. A test checks this against Unicode's own properties.
const HIDDEN_CATEGORY = /^[\p{Cc}\p{Cf}\p{Z}]$/u;
const HIDDEN_RANGES: readonly (readonly [number, number])[] = [
  [0x034f, 0x034f],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180d],
  [0x180f, 0x180f],
  [0x2065, 0x2065],
  [0x2800, 0x2800],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfff8],
  [0xe0000, 0xe0fff],
];

function isHiddenCharacter(character: string): boolean {
  if (character === " " || character === "\t" || character === "\n") return false;
  if (HIDDEN_CATEGORY.test(character)) return true;
  const code = character.codePointAt(0) ?? 0;
  return HIDDEN_RANGES.some(([from, to]) => code >= from && code <= to);
}

function codePointLabel(code: number): string {
  return `⟨U+${code.toString(16).toUpperCase().padStart(4, "0")}⟩`;
}

/**
 * The command with every such character written out as its code point, so the owner confirms
 * what will run and not what it was dressed to look like. Tabs and line breaks stay as they are.
 */
export function showHiddenCharacters(text: string): string {
  let shown = "";
  for (const character of text) {
    shown += isHiddenCharacter(character)
      ? codePointLabel(character.codePointAt(0) ?? 0)
      : character;
  }
  return shown;
}

/**
 * A reply's command as the question draws it: every character outside printable ASCII written
 * out, tabs and line breaks aside. A letter from another alphabet can pass for a Latin one, and
 * right-to-left letters reorder the punctuation around them; neither is anything a shell
 * command needs from an agent's reply.
 */
export function showReplyCommand(command: string): string {
  let shown = "";
  for (const character of command) {
    const code = character.codePointAt(0) ?? 0;
    const plain = character === "\t" || character === "\n" || (code >= 0x20 && code <= 0x7e);
    shown += plain ? character : codePointLabel(code);
  }
  return shown;
}

export interface OwnerCommandIntent {
  text: string;
  typed: boolean;
}

/**
 * Follows the message box's text to know whether the owner typed a command. Typing a "!" into
 * the box starts one; it stays typed while the owner keeps editing after that "!" one key at
 * a time. Text the box is given instead (a restored draft, dictation, a completion) is not
 * typed, and neither is text pasted whole, a line pasted after the "!", or a "!" put in front
 * of text that was already there.
 */
export function trackOwnerCommandIntent(
  previous: OwnerCommandIntent,
  text: string,
  source: "typed" | "replaced",
): OwnerCommandIntent {
  if (text === previous.text) return previous;
  if (source !== "typed") return { text, typed: false };
  if (text === "!") return { text, typed: true };
  return {
    text,
    typed: previous.typed && isKeystroke(previous.text, text) && text.startsWith("!"),
  };
}

/**
 * A key puts one character in, or takes characters out. Anything else was pasted, completed
 * or corrected for the owner: several characters at once, a selection replaced, or letters
 * swapped in place, whatever the length comes to.
 */
function isKeystroke(previous: string, next: string): boolean {
  const grown = next.length - previous.length;
  if (grown > 1 || grown === 0) return false;
  const [shorter, longer] = grown === 1 ? [previous, next] : [next, previous];
  let head = 0;
  while (head < shorter.length && shorter[head] === longer[head]) head += 1;
  let tail = 0;
  while (
    tail < shorter.length - head &&
    shorter[shorter.length - 1 - tail] === longer[longer.length - 1 - tail]
  ) {
    tail += 1;
  }
  // The shorter text is the longer one with a single run of characters left out.
  return head + tail === shorter.length;
}

export interface PendingOwnerCommand {
  command: string;
  /** The text as it stood in the box, returned to it if the command is not run. */
  text: string;
  /** The thread the question was asked in. */
  thread: string | undefined;
  /** Asked from Run on a block in an agent's reply; the message box is not involved. */
  origin?: "reply";
}

/** A question belongs to the thread it was asked in; in any other thread nothing is pending. */
export function pendingOwnerCommand(
  request: PendingOwnerCommand | null,
  thread: string | undefined,
): PendingOwnerCommand | null {
  return request && thread !== undefined && request.thread === thread ? request : null;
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

/** Fences whose blocks are shell commands. Untagged blocks are as often output as commands. */
const REPLY_COMMAND_LANGUAGES: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "shell"]);
/**
 * A reply's command must fit the question whole: at 1400 by 900 the question shows 20 short
 * lines with room to spare. A longer block keeps Copy only. Where a window is smaller still,
 * Run command waits until the owner has scrolled to the end.
 */
export const REPLY_COMMAND_MAX_LINES = 20;
export const REPLY_COMMAND_MAX_CHARACTERS = 1_000;

/** Why a shell block in a finished reply offers no Run. */
export type ReplyCommandRefusal = "too-long" | "blank-lines" | "cut-off" | "transcript";

export type ReplyCommandOffer =
  /** `command` is exactly the text the question shows and the daemon receives. */
  | { kind: "run"; command: string; busy: boolean }
  | { kind: "refused"; reason: ReplyCommandRefusal };

/**
 * Whether a code block in an agent's reply offers Run, and the text it would ask about. Run
 * never runs anything: it opens the question, whatever the block holds, because a reply is
 * model output that a page or file the agent read can shape.
 *
 * The command is the block's own text from the reply, with the fence's closing line breaks
 * and outer spaces removed as the daemon removes them. Nothing else is changed: characters
 * outside plain ASCII stay, for the question to write out. A shell block that misses a rule
 * says which, so the owner knows why it has Copy only; other blocks say nothing.
 */
export function replyCommandRun(input: {
  /** The fence's info string, such as "bash" or "bash title=x"; empty or null when untagged. */
  language: string | null | undefined;
  code: string;
  /** The daemon offers owner commands to this connection and the thread has its message box. */
  supported: boolean;
  /** The reply is complete and shown whole: not still arriving, not cut short for length. */
  finished: boolean;
  /** One of the owner's commands is still running in this thread; Run waits for it. */
  running: boolean;
  /** The reply's blocks whose closing fence is there, as `readFences` reads them. */
  closedBlocks: ReadonlySet<string>;
  /** The reply's last block when its closing fence never came. */
  openBlock: string | null;
}): ReplyCommandOffer | null {
  if (!input.supported || !input.finished) return null;
  const language = input.language?.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!REPLY_COMMAND_LANGUAGES.has(language)) return null;
  const command = input.code.trim();
  if (command.length === 0) return null;
  if (!input.closedBlocks.has(command)) {
    // A reply stopped part way ends inside its last block, which may hold half a command.
    // A block the reading does not follow, such as one in a quote, gets Copy only.
    return input.openBlock === command ? { kind: "refused", reason: "cut-off" } : null;
  }
  const lines = command.split("\n");
  if (command.length > REPLY_COMMAND_MAX_CHARACTERS || lines.length > REPLY_COMMAND_MAX_LINES) {
    return { kind: "refused", reason: "too-long" };
  }
  // An empty line can push what follows below the bottom of the question.
  if (lines.some((line) => line.trim().length === 0)) {
    return { kind: "refused", reason: "blank-lines" };
  }
  // A prompt sign before a command marks a transcript: as written it would not run.
  if (/^\s*\$ /m.test(command)) return { kind: "refused", reason: "transcript" };
  return { kind: "run", command, busy: input.running };
}

export interface ReplyFences {
  /** The text of each block whose closing fence is there, trimmed as a command is. */
  closedBlocks: ReadonlySet<string>;
  /** The last block's text when its closing fence never came, trimmed the same way. */
  openBlock: string | null;
}

/**
 * Reads a reply's fenced blocks. A reply cut short by Stop or an error ends inside its last
 * block, which is left open. Blocks in quotes and blocks indented four columns or more are not
 * read: they are neither closed nor open, and get Copy only.
 */
export function readFences(markdown: string): ReplyFences {
  const closedBlocks = new Set<string>();
  let open: { marker: string; length: number; indent: number; lines: string[] } | null = null;
  for (const line of markdown.split(/\r\n|\r|\n/)) {
    if (!open) {
      const opening = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
      if (opening && !(opening[2][0] === "`" && opening[3].includes("`"))) {
        open = {
          marker: opening[2][0],
          length: opening[2].length,
          indent: opening[1].length,
          lines: [],
        };
      }
      continue;
    }
    const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (closing && closing[1][0] === open.marker && closing[1].length >= open.length) {
      closedBlocks.add(open.lines.join("\n").trim());
      open = null;
      continue;
    }
    // Content lines lose up to the opening fence's indentation, as the parser removes it.
    let skip = 0;
    while (skip < open.indent && line[skip] === " ") skip += 1;
    open.lines.push(line.slice(skip));
  }
  return { closedBlocks, openBlock: open ? open.lines.join("\n").trim() : null };
}

/**
 * Follows the message box after Edit first put a reply's command there. Edited or not, the
 * text is still mostly the agent's, so it keeps the reply's question and label, however small
 * or large the owner's change, until the box is emptied. Sending it empties the box.
 */
export function followEditFirst(fromEditFirst: boolean, boxText: string): boolean {
  return fromEditFirst && boxText.trim() !== "";
}

export interface ReplyCommandNotes {
  lines: number;
  /** The first character outside printable ASCII, written out, or null. */
  outsideAscii: string | null;
  /** sudo cannot ask for a password here: the command gets no keyboard input. */
  sudo: boolean;
  /** The first thing that looks like a placeholder to replace, such as <path>. */
  placeholder: string | null;
}

/** What the question points out about a reply's command. Advice only: it always asks. */
export function replyCommandNotes(command: string): ReplyCommandNotes {
  const outside = /[^\t\n\x20-\x7e]/u.exec(command)?.[0];
  return {
    lines: command.split("\n").length,
    outsideAscii: outside ? codePointLabel(outside.codePointAt(0) ?? 0) : null,
    sudo: /(^|[\s;&|(`])sudo(\s|$)/m.test(command),
    placeholder:
      /(?<!<)<[A-Za-z][\w./-]*>|\{\{[^{}\n]+\}\}|\bYOUR_[A-Z0-9_]+\b/.exec(command)?.[0] ?? null,
  };
}
