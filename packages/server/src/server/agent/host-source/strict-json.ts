/**
 * A strict reader for one JSON object per line, for files Vorteo does not control. It accepts
 * less than `JSON.parse`: the line must be exactly one object, in valid UTF-8, and no object in it
 * may name a key twice, compared after escapes are decoded (`"type"` and `"type"` are the
 * same key). Anything else is refused, never guessed at. Numbers keep the exact text they were
 * written with, so writing them again changes nothing.
 */

/** A JSON number, kept as its own text. */
export class JsonNumber {
  constructor(readonly text: string) {}
}

export type JsonValue = null | boolean | string | JsonNumber | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

export class StrictJsonError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "StrictJsonError";
  }
}

const MAX_DEPTH = 256;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class Parser {
  private at = 0;

  constructor(private readonly text: string) {}

  fail(reason: string): never {
    throw new StrictJsonError(reason);
  }

  private space(): void {
    while (this.at < this.text.length) {
      const char = this.text.charCodeAt(this.at);
      if (char !== 0x20 && char !== 0x09 && char !== 0x0a && char !== 0x0d) return;
      this.at += 1;
    }
  }

  private literal(word: string): void {
    if (!this.text.startsWith(word, this.at)) this.fail("unexpected token");
    this.at += word.length;
  }

  private string(): string {
    const start = this.at;
    if (this.text[this.at] !== '"') this.fail("expected a string");
    this.at += 1;
    while (this.at < this.text.length) {
      const char = this.text.charCodeAt(this.at);
      if (char === 0x22) {
        this.at += 1;
        // The engine decodes escapes exactly as JSON defines them.
        return JSON.parse(this.text.slice(start, this.at)) as string;
      }
      if (char < 0x20) this.fail("control character in a string");
      this.at += char === 0x5c ? 2 : 1;
    }
    return this.fail("unterminated string");
  }

  private number(): JsonNumber {
    NUMBER.lastIndex = this.at;
    const match = NUMBER.exec(this.text);
    if (!match) this.fail("bad number");
    this.at += match[0].length;
    return new JsonNumber(match[0]);
  }

  value(depth: number): JsonValue {
    if (depth > MAX_DEPTH) this.fail("nested too deeply");
    this.space();
    const char = this.text[this.at];
    if (char === "{") return this.object(depth);
    if (char === "[") return this.array(depth);
    if (char === '"') return this.string();
    if (char === "t") return (this.literal("true"), true);
    if (char === "f") return (this.literal("false"), false);
    if (char === "n") return (this.literal("null"), null);
    return this.number();
  }

  object(depth: number): JsonObject {
    this.at += 1;
    // No prototype: a key named __proto__ is an ordinary key.
    const result = Object.create(null) as JsonObject;
    const seen = new Set<string>();
    this.space();
    if (this.text[this.at] === "}") {
      this.at += 1;
      return result;
    }
    for (;;) {
      this.space();
      const key = this.string();
      if (seen.has(key)) this.fail("repeated key");
      seen.add(key);
      this.space();
      if (this.text[this.at] !== ":") this.fail("expected a colon");
      this.at += 1;
      result[key] = this.value(depth + 1);
      this.space();
      const next = this.text[this.at];
      this.at += 1;
      if (next === "}") return result;
      if (next !== ",") this.fail("expected a comma");
    }
  }

  private array(depth: number): JsonValue[] {
    this.at += 1;
    const result: JsonValue[] = [];
    this.space();
    if (this.text[this.at] === "]") {
      this.at += 1;
      return result;
    }
    for (;;) {
      result.push(this.value(depth + 1));
      this.space();
      const next = this.text[this.at];
      this.at += 1;
      if (next === "]") return result;
      if (next !== ",") this.fail("expected a comma");
    }
  }

  end(): void {
    this.space();
    if (this.at !== this.text.length) this.fail("text after the object");
  }
}

/** Reads one line as exactly one JSON object, or throws `StrictJsonError`. */
export function parseStrictObject(line: Buffer | string): JsonObject {
  let text: string;
  try {
    text = typeof line === "string" ? line : decoder.decode(line);
  } catch {
    throw new StrictJsonError("not UTF-8");
  }
  const parser = new Parser(text);
  // Leading space is allowed by JSON; the first value must be an object.
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{")) throw new StrictJsonError("not an object");
  const value = parser.value(0);
  parser.end();
  return value as JsonObject;
}

export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof JsonNumber)
  );
}

/** Writes a value as JSON. Strings are escaped by the engine; numbers keep their own text. */
export function serializeJson(value: JsonValue): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(value);
  if (value instanceof JsonNumber) return value.text;
  if (Array.isArray(value)) return `[${value.map(serializeJson).join(",")}]`;
  return `{${Object.keys(value)
    .map((key) => `${JSON.stringify(key)}:${serializeJson(value[key]!)}`)
    .join(",")}}`;
}
