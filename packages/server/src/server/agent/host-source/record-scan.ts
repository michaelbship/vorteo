/**
 * Reads chosen string values out of one JSON object record without building the record, so a
 * record holding a pasted image costs no more than its bytes. Only string
 * values at the named keys are decoded; everything else is stepped over.
 */

export interface RecordScanSpec {
  /** Top-level keys whose string values are wanted. */
  keys: ReadonlySet<string>;
  /** Objects at these top-level keys are scanned for these keys, as "outer.inner". */
  nested?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Values longer than this, in bytes as written, are cut to their start. */
  maxValueBytes: number;
}

export interface RecordScan {
  values: Map<string, string>;
  /** Values cut to their start because they were longer than the limit. */
  cut: Set<string>;
  /** False when the bytes ended before the record did. */
  complete: boolean;
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const LONGEST_KEY = 256;
// The longest escape, a surrogate pair as two \uXXXX, is 12 bytes.
const LONGEST_ESCAPE = 12;

class Truncated extends Error {}
class Invalid extends Error {}

function isSpace(byte: number | undefined): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

/** The start of a JSON string's text, decoded, cutting at most a broken escape from its end. */
function decodePrefix(raw: string): string {
  for (let cut = 0; cut <= LONGEST_ESCAPE && cut < raw.length; cut += 1) {
    try {
      return JSON.parse(`"${raw.slice(0, raw.length - cut)}"`) as string;
    } catch {
      // A cut through an escape; try one byte shorter.
    }
  }
  throw new Invalid();
}

class Scanner {
  private at = 0;
  readonly values = new Map<string, string>();
  readonly cut = new Set<string>();

  constructor(
    private readonly bytes: Buffer,
    private readonly spec: RecordScanSpec,
  ) {}

  private peek(): number {
    if (this.at >= this.bytes.length) throw new Truncated();
    return this.bytes[this.at]!;
  }

  private skipSpace(): void {
    while (isSpace(this.peek())) this.at += 1;
  }

  private expect(byte: number): void {
    if (this.peek() !== byte) throw new Invalid();
    this.at += 1;
  }

  /** Steps over a string starting at its opening quote; returns the index of its closing quote. */
  private stringEnd(): number {
    this.expect(QUOTE);
    for (;;) {
      const byte = this.peek();
      if (byte === QUOTE) return this.at++;
      if (byte < 0x20) throw new Invalid();
      this.at += byte === BACKSLASH ? 2 : 1;
    }
  }

  private readString(): { raw: string; whole: boolean } {
    const start = this.at + 1;
    const end = this.stringEnd();
    const length = Math.min(end - start, this.spec.maxValueBytes);
    return {
      raw: this.bytes.toString("utf8", start, start + length),
      whole: length === end - start,
    };
  }

  private skipNested(): void {
    let depth = 0;
    do {
      const byte = this.peek();
      if (byte === QUOTE) {
        this.stringEnd();
        continue;
      }
      if (byte === 0x7b || byte === 0x5b) depth += 1;
      else if (byte === 0x7d || byte === 0x5d) depth -= 1;
      this.at += 1;
    } while (depth > 0);
  }

  private skipValue(): void {
    const byte = this.peek();
    if (byte === QUOTE) {
      this.stringEnd();
      return;
    }
    if (byte === 0x7b || byte === 0x5b) {
      this.skipNested();
      return;
    }
    const start = this.at;
    while (!isSpace(this.peek()) && ![0x2c, 0x7d, 0x5d].includes(this.peek())) this.at += 1;
    if (this.at === start) throw new Invalid();
  }

  private key(): string | null {
    const start = this.at + 1;
    const end = this.stringEnd();
    if (end - start > LONGEST_KEY) return null;
    return JSON.parse(this.bytes.toString("utf8", start - 1, end + 1)) as string;
  }

  object(prefix: string, keys: ReadonlySet<string>, nested?: RecordScanSpec["nested"]): void {
    this.skipSpace();
    this.expect(0x7b);
    this.skipSpace();
    if (this.peek() === 0x7d) {
      this.at += 1;
      return;
    }
    for (;;) {
      this.skipSpace();
      const name = this.key();
      this.skipSpace();
      this.expect(0x3a);
      this.skipSpace();
      this.member(prefix, name, keys, nested);
      this.skipSpace();
      const next = this.peek();
      this.at += 1;
      if (next === 0x7d) return;
      if (next !== 0x2c) throw new Invalid();
    }
  }

  private member(
    prefix: string,
    name: string | null,
    keys: ReadonlySet<string>,
    nested?: RecordScanSpec["nested"],
  ): void {
    const path = `${prefix}${name}`;
    const inner = name === null ? undefined : nested?.get(name);
    if (name !== null && keys.has(name) && this.peek() === QUOTE) {
      // A repeated key could read differently to another parser, so the record is not trusted.
      if (this.values.has(path)) throw new Invalid();
      const { raw, whole } = this.readString();
      this.values.set(path, whole ? (JSON.parse(`"${raw}"`) as string) : decodePrefix(raw));
      if (!whole) this.cut.add(path);
    } else if (inner && this.peek() === 0x7b) {
      this.object(`${path}.`, inner);
    } else {
      this.skipValue();
    }
  }
}

/** Scans one record. Null when it is not a JSON object. */
export function scanRecord(bytes: Buffer, spec: RecordScanSpec): RecordScan | null {
  const scanner = new Scanner(bytes, spec);
  try {
    scanner.object("", spec.keys, spec.nested);
    return { values: scanner.values, cut: scanner.cut, complete: true };
  } catch (error) {
    if (error instanceof Truncated) {
      return { values: scanner.values, cut: scanner.cut, complete: false };
    }
    if (error instanceof Invalid || error instanceof SyntaxError) return null;
    throw error;
  }
}
