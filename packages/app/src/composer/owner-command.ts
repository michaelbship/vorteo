import type { StreamItem } from "@/types/stream";
import type { MessagePayload } from "./types";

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

/** Classify the live editor value. A submission without editor provenance always asks first. */
export function ownerCommandSubmission(
  payload: Pick<MessagePayload, "text" | "rawText">,
  typedAsCommand: (text: string) => boolean,
): { text: string; typed: boolean } {
  const { text, rawText } = payload;
  return { text: rawText ?? text, typed: rawText !== undefined && typedAsCommand(rawText) };
}

// Escape the marker delimiters too, so literal text cannot imitate a hidden character.
// Keep ordinary spaces and line breaks so multiline commands stay readable.
export function showHiddenCharacters(text: string): string {
  return text.replace(
    /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Z}\u2800⟨⟩]/gu,
    (character) => {
      if (character === " " || character === "\n") return character;
      return codePointLabel(character.codePointAt(0)!);
    },
  );
}

function codePointLabel(code: number): string {
  return `⟨U+${code.toString(16).toUpperCase().padStart(4, "0")}⟩`;
}

/**
 * A reply's command as the question draws it: every character outside printable ASCII written
 * out, line breaks aside. A letter from another alphabet can pass for a Latin one, and
 * right-to-left letters reorder the punctuation around them; neither is anything a shell
 * command needs from an agent's reply.
 */
export function showReplyCommand(command: string): string {
  let shown = "";
  for (const character of command) {
    const code = character.codePointAt(0) ?? 0;
    const plain = character === "\n" || (code >= 0x20 && code <= 0x7e);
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
  if (text === "!" && !previous.text) return { text, typed: true };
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
export function findRunningOwnerCommandId(
  ...segments: ReadonlyArray<readonly StreamItem[]>
): string | null {
  let closed: Set<string> | undefined;
  for (let segment = segments.length - 1; segment >= 0; segment -= 1) {
    const items = segments[segment];
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (item.kind !== "tool_call" || item.payload.source !== "agent") continue;
      const { callId, name, status } = item.payload.data;
      if (name !== "owner_command" || !callId.startsWith(OWNER_COMMAND_CALL_ID_PREFIX)) continue;
      if (status !== "running") (closed ??= new Set()).add(callId);
      else if (!closed?.has(callId)) return callId.slice(OWNER_COMMAND_CALL_ID_PREFIX.length);
    }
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
  /** Every fence in the reply is one md4c draws closed, as `readReplyFences` proves. */
  runnable: boolean;
  /** The reply's last block when it stopped inside it; only names the block for its note. */
  openBlock: string | null;
}): ReplyCommandOffer | null {
  if (!input.supported || !input.finished) return null;
  const language = input.language?.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!REPLY_COMMAND_LANGUAGES.has(language)) return null;
  const command = input.code.trim();
  if (command.length === 0) return null;
  // A reply stopped part way ends inside its last block. The note names that block by its
  // text; a wrong match only moves the note, because nothing in such a reply offers Run.
  if (input.openBlock === command) return { kind: "refused", reason: "cut-off" };
  // Otherwise a reply whose fences cannot all be proved closed offers no Run and no note.
  if (!input.runnable) return null;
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
  /** The reply passes the allow-list in `readReplyFences`: every fence md4c draws is closed. */
  runnable: boolean;
  /** The last block's text when the reply stopped inside it, for its note; otherwise null. */
  openBlock: string | null;
}

/** A0. The longest reply read: far below the stack the web parser copies the reply onto. */
const REPLY_FENCES_MAX_LENGTH = 100_000;

/**
 * A1. Every UTF-16 unit is LF, printable ASCII, or part of a well-formed character from
 * U+00A0 up, other than U+2028, U+2029, U+FEFF, U+FFFE and U+FFFF. Refused: NUL, tab, CR and
 * every other C0 control, DEL, every C1 control (NEL among them), the line and paragraph
 * separators, the byte order mark, the two noncharacters, and any surrogate not in a pair.
 * A lone surrogate makes the web parser's glue drop the end of the reply, and NUL ends it.
 */
function readsAsWritten(text: string, off: ReadonlySet<ReplyFenceRule>): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (isPlainUnit(unit) || isSwitchedOffUnit(unit, off)) continue;
    if (isHighSurrogate(unit)) {
      // NaN past the end.
      if (!isLowSurrogate(text.charCodeAt(index + 1))) return false;
      index += 1;
      continue;
    }
    if (isRefusedUnit(unit)) return false;
  }
  return true;
}

function isPlainUnit(unit: number): boolean {
  return unit === 0x0a || (unit >= 0x20 && unit <= 0x7e);
}

function isHighSurrogate(unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdbff;
}

function isLowSurrogate(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

/** Controls, the separators, BOM, the noncharacters, and a low half with no high half before it. */
function isRefusedUnit(unit: number): boolean {
  if (unit < 0xa0 || isLowSurrogate(unit)) return true;
  return (
    unit === 0x2028 || unit === 0x2029 || unit === 0xfeff || unit === 0xfffe || unit === 0xffff
  );
}

/** Only the test that shows each rule is needed switches one off. */
function isSwitchedOffUnit(unit: number, off: ReadonlySet<ReplyFenceRule>): boolean {
  if (off.size === 0) return false;
  if (unit === 0x00) return off.has("nul");
  if (unit === 0x0d) return off.has("cr");
  if (unit === 0x09) return off.has("tab");
  return (isHighSurrogate(unit) || isLowSurrogate(unit)) && off.has("surrogate");
}

// Every container prefix md4c can read, over-approximated; no tabs are left after A1.
const CONTAINER_PREFIX = /^(?:[ >]|[-+*](?= |$)|\d+[.)](?= |$))*/;
const FENCE_START = /^(?:`{3}|~{3})/;
const OPENING_FENCE = /^(`{3,}|~{3,})([\x20-\x7e]*)$/;
const ANY_OPENING_FENCE = /^(`{3,}|~{3,})([^\n]*)$/;

/**
 * The rules the proof needs, by name, so a test can switch one off and see the comparison with
 * md4c fail. Product code always applies every rule.
 */
export type ReplyFenceRule =
  | "nul"
  | "cr"
  | "tab"
  | "surrogate"
  | "prefix"
  | "fence-line-ascii"
  | "html"
  | "table"
  | "end";
const EVERY_RULE: ReadonlySet<ReplyFenceRule> = new Set();

/**
 * Decides, for a whole reply, whether its code blocks can offer Run. The renderer's parser,
 * md4c, gives a code block only its text, so whether the block closed is proved here for the
 * whole reply, from md4c's own reading of the same bytes, and never matched by text. It is an
 * allow-list: a reply offers Run only when all of these hold, and anything else refuses it.
 *
 * - A0: at most 100,000 units;
 * - A1: only LF, printable ASCII and well-formed characters from U+00A0 up (see above), so the
 *   reply reaches md4c whole, md4c's lines are the LF-separated ones, and every other
 *   character is opaque to both readings;
 * - A3: every fence at the left margin (none in a list item, a quote or an indentation), its
 *   line printable ASCII, and no backtick in a backtick fence's info string;
 * - A4: inside a fence, a line that starts like its closing fence is one, with only spaces
 *   after it;
 * - A5: no line starts with "<" after any container prefix, so no HTML block can start;
 * - A6: no fence opens under a table line (one with "|" since the last blank line or fence);
 * - A7: the reply does not end inside a fence.
 *
 * Under these, md4c's fences are exactly the margin fences followed here, and each is closed.
 * The checks compare only with ASCII: no ".", no "\s" and no regular expression flags. A reply
 * that breaks A7 alone stopped inside its last block, whose text is returned for its note.
 */
export function readReplyFences(
  markdown: string,
  /** Rules switched off. Only the test that shows each rule is needed passes any. */
  off: ReadonlySet<ReplyFenceRule> = EVERY_RULE,
): ReplyFences {
  const refused: ReplyFences = { runnable: false, openBlock: null };
  if (markdown.length > REPLY_FENCES_MAX_LENGTH) return refused;
  if (!readsAsWritten(markdown, off)) return refused;
  let open: OpenFence | null = null;
  let tableLine = false;
  // A2: no CR is left, so these are md4c's lines.
  for (const line of markdown.split("\n")) {
    if (open) {
      const inside = readFenceLine(line, open);
      if (inside === "refused") return refused;
      if (inside === "closed") {
        open = null;
        // md4c treats a closing fence as a blank line: it ends a table.
        tableLine = false;
      }
      continue;
    }
    const outside = readOutsideLine(line, tableLine, off);
    if (outside.kind === "refused") return refused;
    if (outside.kind === "opened") open = outside.fence;
    else tableLine = outside.tableLine;
  }
  if (open && off.has("end")) return { runnable: true, openBlock: null };
  return open
    ? { runnable: false, openBlock: open.lines.join("\n").trim() }
    : { runnable: true, openBlock: null };
}

interface OpenFence {
  marker: string;
  length: number;
  lines: string[];
}

/**
 * A4: inside a fence, a line that starts like its closing fence (up to three spaces, then the
 * fence's character at least as many times) is one, and only spaces may follow it.
 */
function readFenceLine(line: string, open: OpenFence): "closed" | "content" | "refused" {
  let start = 0;
  while (start < 3 && line[start] === " ") start += 1;
  let end = start;
  while (line[end] === open.marker) end += 1;
  if (end - start < open.length) {
    open.lines.push(line);
    return "content";
  }
  return /^ *$/.test(line.slice(end)) ? "closed" : "refused";
}

type OutsideLine =
  | { kind: "refused" }
  | { kind: "opened"; fence: OpenFence }
  | { kind: "text"; tableLine: boolean };

/** A line outside any fence: a blank line, text, or a margin fence that opens (A3, A5, A6). */
function readOutsideLine(
  line: string,
  tableLine: boolean,
  off: ReadonlySet<ReplyFenceRule>,
): OutsideLine {
  if (/^ *$/.test(line)) return { kind: "text", tableLine: false };
  const prefix = CONTAINER_PREFIX.exec(line)?.[0] ?? "";
  const rest = line.slice(prefix.length);
  if (rest.startsWith("<") && !off.has("html")) return { kind: "refused" };
  if (!FENCE_START.test(rest)) return { kind: "text", tableLine: tableLine || line.includes("|") };
  if (prefix !== "" && !off.has("prefix")) return { kind: "refused" };
  if (tableLine && !off.has("table")) return { kind: "refused" };
  const opening = (off.has("fence-line-ascii") ? ANY_OPENING_FENCE : OPENING_FENCE).exec(rest);
  if (!opening || (opening[1][0] === "`" && opening[2].includes("`"))) return { kind: "refused" };
  return { kind: "opened", fence: { marker: opening[1][0], length: opening[1].length, lines: [] } };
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
  const placeholder = /(?<!<)<[A-Za-z][\w./-]*>|\{\{[^{}\n]+\}\}|\bYOUR_[A-Z0-9_]+\b/.exec(
    command,
  )?.[0];
  // Tabs too: the question writes them out as codes.
  const outside = /[^\n\x20-\x7e]/u.exec(command)?.[0];
  return {
    lines: command.split("\n").length,
    outsideAscii: outside ? codePointLabel(outside.codePointAt(0) ?? 0) : null,
    sudo: /(^|[\s;&|(`])sudo(\s|$)/m.test(command),
    // Written out as the command is, so a control inside it cannot reorder the advice.
    placeholder: placeholder === undefined ? null : showReplyCommand(placeholder),
  };
}
