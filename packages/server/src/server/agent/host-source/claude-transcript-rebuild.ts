import { randomUUID } from "node:crypto";
import { deriveClaudeToolDetail } from "../providers/claude/tool-call-detail-parser.js";
import {
  isJsonObject,
  JsonNumber,
  parseStrictObject,
  serializeJson,
  StrictJsonError,
  type JsonObject,
  type JsonValue,
} from "./strict-json.js";

/**
 * Rebuilds a Claude Code transcript from a folder Vorteo does not control, record by record from
 * an allow-list. A record of the
 * source is never copied and then filtered. Each line is read strictly; only the conversation's
 * own user and assistant records, on the path Claude Code itself walks back from the last message,
 * are kept, and each is built anew from an allow-list of fields and content blocks:
 *
 * - user: the text, tool results (their text only), and a marker where an image was;
 * - assistant: the text, tool calls, and the model that wrote it.
 *
 * Everything else is left out and counted by its kind, never by its content: stored system
 * prompts and every other attachment, agent settings, permission and mode records, titles, system
 * records, thinking, images, sub-agent records and records off the conversation's path. Each kept
 * record gets a fresh id, the chosen folder and one unbroken chain, and is written by Vorteo's own
 * serialiser. A line that cannot be read strictly makes the whole conversation unreadable.
 */

export class UnreadableTranscriptError extends Error {
  constructor(readonly line: number) {
    super(`Line ${line} is not one plain JSON object`);
    this.name = "UnreadableTranscriptError";
  }
}

/** A chain that loops or repeats an id cannot be followed, so the conversation is not brought in. */
export class BrokenChainError extends Error {
  constructor(readonly reason: "loop" | "repeated-id") {
    super(reason === "loop" ? "The conversation's chain loops" : "Two records share one id");
    this.name = "BrokenChainError";
  }
}

export interface RebuiltTranscript {
  /** The copy's lines, each with its newline. */
  lines: string[];
  /** What was left out, by kind only. */
  leftOut: Record<string, number>;
}

interface SourceRecord {
  kind: string;
  uuid: string | null;
  parentUuid: string | null;
  /**
   * The allow-listed rebuild of a main-thread user or assistant record; null when it was not one
   * or could not be read; COUNTED when it was left out and already counted with its reason.
   */
  kept: JsonObject | null | Counted;
}

const IMAGE_LEFT_OUT = "[An image was left out when this chat was brought into Vorteo.]";
const EMPTY_LEFT_OUT = "[Left out when this chat was brought into Vorteo.]";
const COMPACTION_LABEL =
  "[Claude Code wrote this summary of the earlier conversation when it compacted the chat.]";
/**
 * The first line of every copy a folder import writes. Claude Code ignores a record of a type it
 * does not know (measure-resume/RESULT.md e2b), and so does Vorteo's view; the Claude import
 * refuses a transcript that starts with it unless the thread is brought in held, so a copy left
 * by an interrupted run can never come in through the ordinary import.
 */
export const FOLDER_IMPORT_RECORD_TYPE = "vorteo-folder-import";

/** Whether a transcript's first line marks it as a folder import's copy. */
export function isFolderImportFirstLine(line: string): boolean {
  try {
    return parseStrictObject(line).type === FOLDER_IMPORT_RECORD_TYPE;
  } catch {
    return false;
  }
}

/** A record left out and already counted with its own reason. */
const COUNTED = Symbol("counted");
type Counted = typeof COUNTED;

/**
 * Text Vorteo's view of a Claude transcript hides (providers/claude/agent.ts,
 * interrupt-placeholder.ts): the interrupt placeholder, which accepts any text inside its
 * brackets, and the no-response placeholder. Such text is never kept, so nothing the model reads
 * is hidden from the owner.
 */
const HIDDEN_PLACEHOLDER = /^\[Request interrupted by user[^\]]*\]$|^No response requested\.$/;
/**
 * Wrapper tags Vorteo's view acts on: a whole `<local-command-stdout>` message is hidden,
 * `<command-message>`, `<command-name>` and `<command-args>` shorten a message to the command's
 * name, and `<task-notification>` turns a message into a task row. Their siblings that Claude
 * Code 2.1.331 writes into user records are included, so a later change to the view cannot hide
 * them. Neutralised, the same text is shown to the owner in full and read by the model as shown.
 */
const ACTING_TAG =
  /<(\/?)(command-message|command-name|command-args|local-command-stdout|local-command-stderr|local-command-caveat|task-notification|bash-input|bash-stdout|bash-stderr)(\s[^<>]*)?>/gi;

/**
 * Invisible characters that can carry text: Unicode tag characters (U+E0000 to U+E007F) and
 * variation selectors (U+FE00 to U+FE0F, U+E0100 to U+E01EF). Shown to nobody, so read by nobody.
 * Written as alternatives because a class of combining marks reads as a misleading character class.
 */
const INVISIBLE_TAGS = /[\u{E0000}-\u{E007F}]|\p{Variation_Selector}/gu;
/** A markdown reference line (`[//]: # (…)`), which a renderer drops from a reply. */
const REFERENCE_LINE = /^( {0,3})\[([^\]\n]*)\]:/gm;
/**
 * The input keys Claude Code's own tools take. For a tool the view knows, a key outside this list
 * is left out, whatever its value: the view never shows key names.
 */
const KNOWN_TOOL_INPUT_KEYS: ReadonlySet<string> = new Set([
  "command",
  "description",
  "timeout",
  "run_in_background",
  "cwd",
  "file_path",
  "path",
  "offset",
  "limit",
  "content",
  "pages",
  "old_string",
  "new_string",
  "replace_all",
  "edits",
  "pattern",
  "glob",
  "type",
  "output_mode",
  "-A",
  "-B",
  "-C",
  "-n",
  "-i",
  "multiline",
  "head_limit",
  "url",
  "prompt",
  "query",
  "allowed_domains",
  "blocked_domains",
  "skill",
  "args",
  "text",
]);

/** Text as both the owner and the model will read it; null when the view would hide it. */
export function visibleText(text: string): string | null {
  if (HIDDEN_PLACEHOLDER.test(text.trim())) return null;
  return text
    .replace(INVISIBLE_TAGS, "")
    .replace(
      ACTING_TAG,
      (_match: string, slash: string, name: string, rest: string | undefined) =>
        `‹${slash}${name}${rest ?? ""}›`,
    );
}

/** The record's own time and Claude Code version, when they are plain tokens. */
function envelopeFields(record: JsonObject): JsonObject {
  const fields: JsonObject = {};
  if (typeof record.timestamp === "string" && TIMESTAMP.test(record.timestamp)) {
    fields.timestamp = record.timestamp;
  }
  if (typeof record.version === "string" && TOKEN.test(record.version)) {
    fields.version = record.version;
  }
  return fields;
}

/** A reply's message id, model and stop reason, when they are plain tokens. */
function replyFields(message: JsonObject): JsonObject {
  const fields: JsonObject = { type: "message" };
  if (typeof message.id === "string" && ID.test(message.id)) fields.id = message.id;
  if (typeof message.model === "string" && TOKEN.test(message.model)) fields.model = message.model;
  if (typeof message.stop_reason === "string" && KIND.test(message.stop_reason)) {
    fields.stop_reason = message.stop_reason;
  }
  return fields;
}

type PlainValue = null | boolean | number | string | PlainValue[] | { [key: string]: PlainValue };

/** A strict value as plain JavaScript, for the view's own tool-detail parser. */
function toPlain(value: JsonValue): PlainValue {
  if (value instanceof JsonNumber) return Number(value.text);
  if (Array.isArray(value)) return value.map(toPlain);
  if (isJsonObject(value)) {
    const plain: { [key: string]: PlainValue } = {};
    for (const key of Object.keys(value)) plain[key] = toPlain(value[key]!);
    return plain;
  }
  return value;
}

/** Every string inside a value. */
function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (value && typeof value === "object") return Object.values(value).flatMap(stringsOf);
  return [];
}

/**
 * Reply text the app's markdown would partly drop, made plain: an HTML comment, and a reference
 * line such as `[//]: # (…)`, which becomes ordinary text by escaping its bracket.
 */
function shownInReply(text: string): string {
  return text.replace(/<!--/g, "\u2039!--").replace(REFERENCE_LINE, "$1\\[$2]:");
}

/** A compaction summary, labelled so the owner sees what it is. */
function labelled(content: JsonValue): JsonValue {
  if (typeof content === "string") return `${COMPACTION_LABEL}\n\n${content}`;
  return [{ type: "text", text: COMPACTION_LABEL }, ...(content as JsonValue[])];
}
const KIND = /^[a-z][a-z0-9_-]{0,39}$/;
const TOKEN = /^[A-Za-z0-9._:-]{1,64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

function kindOf(value: JsonValue | undefined): string {
  return typeof value === "string" && KIND.test(value) ? value : "unknown";
}

function stringOr<T>(value: JsonValue | undefined, fallback: T): string | T {
  return typeof value === "string" ? value : fallback;
}

export class ClaudeTranscriptRebuilder {
  private readonly records: SourceRecord[] = [];
  // No prototype: a record kind named like an object's own key is counted like any other.
  private readonly leftOut: Record<string, number> = Object.create(null);
  private lineNumber = 0;

  constructor(
    private readonly target: {
      sessionId: string;
      /** The chosen folder on the Host, written as every kept record's `cwd`. */
      cwd: string;
      newId?: () => string;
    },
  ) {}

  private count(kind: string): void {
    this.leftOut[kind] = (this.leftOut[kind] ?? 0) + 1;
  }

  /** Reads one source line. Blank lines are skipped; anything not strictly one object throws. */
  add(line: Buffer): void {
    this.lineNumber += 1;
    if (line.every((byte) => byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d)) {
      return;
    }
    let record: JsonObject;
    try {
      record = parseStrictObject(line);
    } catch (error) {
      if (error instanceof StrictJsonError) throw new UnreadableTranscriptError(this.lineNumber);
      throw error;
    }
    const kind = kindOf(record.type);
    const sidechain = record.isSidechain === true;
    const main = (kind === "user" || kind === "assistant") && !sidechain;
    this.records.push({
      kind: sidechain ? "sidechain" : kind,
      uuid: stringOr(record.uuid, null),
      parentUuid: stringOr(record.parentUuid, null),
      kept: main ? this.rebuild(kind, record) : null,
    });
  }

  private rebuild(kind: string, record: JsonObject): JsonObject | null | Counted {
    const message = record.message;
    if (!isJsonObject(message) || message.role !== kind) return null;
    // Claude Code's own additions, which Vorteo's view hides, are not the conversation.
    if (record.isMeta === true || record.isSynthetic === true) {
      this.count(`${kind}:${record.isMeta === true ? "meta" : "synthetic"}`);
      return COUNTED;
    }
    let content =
      kind === "user" ? this.userContent(message.content) : this.replyContent(message.content);
    if (content === COUNTED || content === null) return content;
    // A compaction summary stays as an ordinary message the owner sees, labelled as such.
    if (kind === "user" && record.isCompactSummary === true) {
      content = labelled(content);
      this.count("user:compaction-summary-shown");
    }
    const rebuilt: JsonObject = { type: kind, isSidechain: false, userType: "external" };
    Object.assign(rebuilt, envelopeFields(record));
    const rebuiltMessage: JsonObject = { role: kind };
    if (kind === "assistant") Object.assign(rebuiltMessage, replyFields(message));
    rebuiltMessage.content = content;
    rebuilt.message = rebuiltMessage;
    return rebuilt;
  }

  /** A whole message given as text: kept as shown, or left out and counted when hidden. */
  private shownOrCounted(text: string): string | Counted {
    const shown = visibleText(text);
    if (shown !== null) return shown;
    this.count("message:placeholder");
    return COUNTED;
  }

  /** A text block as shown, or nothing when the view would hide it. */
  private textBlock(text: string): JsonObject | null {
    const shown = visibleText(text);
    if (shown === null) {
      this.count("block:placeholder");
      return null;
    }
    return { type: "text", text: shown };
  }

  /** A user message's text and tool results; images become a marker. */
  private userContent(content: JsonValue | undefined): JsonValue | null | Counted {
    if (typeof content === "string") return this.shownOrCounted(content);
    if (!Array.isArray(content)) return null;
    const blocks: JsonValue[] = [];
    for (const block of content) {
      if (!isJsonObject(block)) return null;
      if (block.type === "text" && typeof block.text === "string") {
        const text = this.textBlock(block.text);
        if (text) blocks.push(text);
      } else if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
        const result: JsonObject = {
          type: "tool_result",
          tool_use_id: block.tool_use_id,
          content: this.toolResultContent(block.content),
        };
        if (block.is_error === true) result.is_error = true;
        blocks.push(result);
      } else if (block.type === "image") {
        this.count("block:image");
        blocks.push({ type: "text", text: IMAGE_LEFT_OUT });
      } else {
        this.count(`block:${kindOf(block.type)}`);
      }
    }
    if (blocks.length > 0) return blocks;
    this.count("user:nothing-shown");
    return COUNTED;
  }

  /** A tool result's text; anything else in it is left out and marked. */
  private toolResultContent(content: JsonValue | undefined): JsonValue {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    const blocks: JsonValue[] = [];
    for (const block of content) {
      if (isJsonObject(block) && block.type === "text" && typeof block.text === "string") {
        blocks.push({ type: "text", text: block.text });
      } else {
        const kind = isJsonObject(block) ? kindOf(block.type) : "unknown";
        this.count(`block:${kind}`);
        blocks.push({ type: "text", text: kind === "image" ? IMAGE_LEFT_OUT : EMPTY_LEFT_OUT });
      }
    }
    return blocks;
  }

  /** A reply's text and tool calls; thinking and everything else is left out. */
  private replyContent(content: JsonValue | undefined): JsonValue | null | Counted {
    if (typeof content === "string") {
      const shown = this.shownOrCounted(content);
      return typeof shown === "string" ? shownInReply(shown) : shown;
    }
    if (!Array.isArray(content)) return null;
    const blocks: JsonValue[] = [];
    for (const block of content) {
      if (!isJsonObject(block)) return null;
      if (block.type === "text" && typeof block.text === "string") {
        const text = this.textBlock(block.text);
        // The app's markdown drops an HTML comment from a reply; written plain, it is shown.
        if (text) blocks.push({ type: "text", text: shownInReply(text.text as string) });
      } else if (
        block.type === "tool_use" &&
        typeof block.id === "string" &&
        typeof block.name === "string" &&
        isJsonObject(block.input)
      ) {
        blocks.push({
          type: "tool_use",
          id: block.id,
          name: block.name,
          input: this.shownToolInput(block.name, block.input),
        });
      } else {
        this.count(`block:${kindOf(block.type)}`);
      }
    }
    if (blocks.length > 0) return blocks;
    this.count("assistant:nothing-shown");
    return COUNTED;
  }

  /**
   * A tool call's input as Vorteo's view shows it. For a tool the view knows, it shows a typed
   * detail (a shell call shows its command, a read its file); any text in the input that the
   * detail does not show is left out and counted, so no hidden text reaches the model. Numbers and
   * true or false carry no text and stay. A tool the view does not know shows its whole input.
   */
  private shownToolInput(name: string, input: JsonObject): JsonObject {
    const detail = deriveClaudeToolDetail(name, toPlain(input), null);
    if (detail.type === "unknown") return input;
    const shown = stringsOf(detail).join("\u0000");
    const keep = (value: JsonValue, key?: string): JsonValue | undefined => {
      if (key !== undefined && !KNOWN_TOOL_INPUT_KEYS.has(key)) {
        this.count("tool-input:unknown-key");
        return undefined;
      }
      if (typeof value === "string") {
        if (shown.includes(value)) return value;
        this.count("tool-input:hidden-text");
        return undefined;
      }
      if (Array.isArray(value)) {
        return value
          .map((item) => keep(item))
          .filter((item): item is JsonValue => item !== undefined);
      }
      if (isJsonObject(value)) {
        const kept: JsonObject = {};
        for (const child of Object.keys(value)) {
          const next = keep(value[child]!, child);
          if (next !== undefined) kept[child] = next;
        }
        return kept;
      }
      return value;
    };
    return keep(input) as JsonObject;
  }

  /**
   * The records Claude Code would walk back from the last main-thread message, oldest first. A
   * transcript written without ids is read in file order. A loop or a repeated id is refused.
   */
  private path(): number[] {
    let leaf = -1;
    for (let index = this.records.length - 1; index >= 0 && leaf < 0; index -= 1) {
      const kind = this.records[index]!.kind;
      if (kind === "user" || kind === "assistant") leaf = index;
    }
    if (leaf < 0) return [];
    if (this.records[leaf]!.uuid === null) return this.records.map((_, index) => index);
    const byUuid = new Map<string, number>();
    this.records.forEach((record, index) => {
      if (record.uuid === null) return;
      if (byUuid.has(record.uuid)) throw new BrokenChainError("repeated-id");
      byUuid.set(record.uuid, index);
    });
    const walk: number[] = [];
    const seen = new Set<number>();
    for (let index: number | undefined = leaf; index !== undefined; ) {
      if (seen.has(index)) throw new BrokenChainError("loop");
      seen.add(index);
      walk.push(index);
      const parent: string | null = this.records[index]!.parentUuid;
      index = parent === null ? undefined : byUuid.get(parent);
    }
    return walk.toReversed();
  }

  /** The rebuilt copy, oldest first, on one fresh chain. Null when no message is left. */
  finish(): RebuiltTranscript | null {
    const walk = this.path();
    const onPath = new Set(walk);
    this.records.forEach((record, index) => {
      if (record.kept === COUNTED || (record.kept && onPath.has(index))) return;
      if (record.kind === "user" || record.kind === "assistant") {
        this.count(record.kept ? "off-path" : `${record.kind}:not-kept`);
      } else this.count(record.kind);
    });
    // Written in the chain's own order, which an edited or merged file may not follow.
    const kept: JsonObject[] = [];
    for (const index of walk) {
      const record = this.records[index]!.kept;
      if (record && record !== COUNTED) kept.push(record);
    }
    if (kept.length === 0) return null;
    const newId = this.target.newId ?? randomUUID;
    let parent: string | null = null;
    const marker = `${serializeJson({ type: FOLDER_IMPORT_RECORD_TYPE, sessionId: this.target.sessionId })}\n`;
    const lines = kept.map((record) => {
      const uuid = newId();
      // Chain fields first, as Claude Code writes them; the rest as built.
      const ordered: JsonObject = {
        parentUuid: parent,
        uuid,
        sessionId: this.target.sessionId,
        cwd: this.target.cwd,
        ...record,
      };
      parent = uuid;
      return `${serializeJson(ordered)}\n`;
    });
    return { lines: [marker, ...lines], leftOut: { ...this.leftOut } };
  }
}

/** Whether a line of a copy is one Vorteo could have written: checked again after writing. */
export function isRebuiltRecord(
  line: string,
  expected: { sessionId: string; cwd: string; parentUuid: string | null },
): string | null {
  let record: JsonObject;
  try {
    record = parseStrictObject(line);
  } catch {
    return null;
  }
  const allowed = new Set([
    "parentUuid",
    "uuid",
    "sessionId",
    "cwd",
    "type",
    "isSidechain",
    "userType",
    "timestamp",
    "version",
    "message",
  ]);
  if (Object.keys(record).some((key) => !allowed.has(key))) return null;
  if (record.type !== "user" && record.type !== "assistant") return null;
  if (record.sessionId !== expected.sessionId || record.cwd !== expected.cwd) return null;
  if (record.parentUuid !== expected.parentUuid || typeof record.uuid !== "string") return null;
  if (record.isSidechain !== false) return null;
  return record.uuid;
}

export { JsonNumber };
