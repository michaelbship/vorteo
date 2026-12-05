import { constants, createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const WRITE_CHUNK_BYTES = 1024 * 1024;

export interface CodexSessionCarryInput {
  threadId: string;
  sourceHome: string;
  targetHome: string;
}

/**
 * Makes one Codex thread resumable from another account's `CODEX_HOME`. Codex keeps a thread
 * as an append-only rollout, `sessions/<yyyy>/<mm>/<dd>/rollout-<time>-<id>.jsonl`, finds it by
 * id and rebuilds its own index from the file. The layout is undocumented, so anything
 * unexpected declines the carry. The source is only read.
 *
 * Reasoning records hold content encrypted to the organization that produced it, and the
 * service refuses it from another account, so they are left out. Messages, tool calls and tool
 * outputs are kept. The target's rollout only ever grows: when it already holds this thread from
 * an earlier switch, its own records stay, reasoning included, and only what the source added
 * since is appended.
 *
 * Returns false, changing nothing, when the source has no rollout, when a record other than
 * reasoning holds encrypted content, or when the target holds records the source does not
 * continue.
 */
export async function carryCodexSession(input: CodexSessionCarryInput): Promise<boolean> {
  const { threadId } = input;
  if (!THREAD_ID.test(threadId)) return false;
  const [sourceRoot, targetRoot] = await Promise.all([
    resolveRoot(input.sourceHome),
    resolveRoot(input.targetHome),
  ]);
  const relative = await findRollout(sourceRoot, threadId);
  if (!relative) return false;
  if (sourceRoot === targetRoot) return true;

  const source = path.join(sourceRoot, relative);
  const target = path.join(targetRoot, relative);
  // Accounts whose session folders are one linked folder already share the thread.
  if (await sameFile(source, target)) return true;
  const existing = await entryKind(target);
  if (existing === "other" || (existing === "file" && !(await endsWithNewline(target)))) {
    return false;
  }
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  // The rollout is rebuilt beside the target and renamed: a resume never reads a partial file.
  const staged = `${target}.carry-${process.pid}`;
  try {
    if (existing === "file") await fs.copyFile(target, staged, constants.COPYFILE_FICLONE);
    else await fs.writeFile(staged, "", { mode: 0o600 });
    const held = existing === "file" ? portableLines(target, false) : null;
    try {
      if (!(await appendMissingRecords(source, held, staged))) return false;
    } finally {
      // A declined carry stops reading the target early; returning the reader closes the file.
      await held?.return(undefined);
    }
    await fs.chmod(staged, 0o600);
    await fs.rename(staged, target);
    return true;
  } finally {
    await fs.rm(staged, { force: true });
  }
}

/** Appends to `staged` every portable source record beyond those the target already holds. */
async function appendMissingRecords(
  source: string,
  held: AsyncIterator<string | null> | null,
  staged: string,
): Promise<boolean> {
  const output = await fs.open(staged, "a");
  try {
    let remaining = held;
    let pending: string[] = [];
    let pendingBytes = 0;
    for await (const line of portableLines(source, true)) {
      // Encrypted content outside reasoning is new to this code: it may be account-bound too.
      if (line === null) return false;
      const next = remaining ? await remaining.next() : null;
      if (next && !next.done) {
        if (next.value !== line) return false;
        continue;
      }
      remaining = null;
      pending.push(line, "\n");
      pendingBytes += line.length + 1;
      if (pendingBytes < WRITE_CHUNK_BYTES) continue;
      await output.write(pending.join(""));
      pending = [];
      pendingBytes = 0;
    }
    // Records on the target that the source lacks belong to a conversation that went elsewhere.
    if (remaining && !(await remaining.next()).done) return false;
    if (pending.length > 0) await output.write(pending.join(""));
    return true;
  } finally {
    await output.close();
  }
}

/**
 * A rollout's records without reasoning, one line each. With `strict`, a record that holds
 * encrypted content anywhere else is reported as null.
 */
async function* portableLines(file: string, strict: boolean): AsyncGenerator<string | null> {
  const input = createReadStream(file);
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (line.length === 0) continue;
      const kind = classify(line);
      if (kind === "reasoning") continue;
      yield kind === "encrypted" && strict ? null : line;
    }
  } finally {
    lines.close();
    // Closing the line reader leaves a file that was not read to its end open.
    await new Promise<void>((resolve) => input.close(() => resolve()));
  }
}

function classify(line: string): "reasoning" | "encrypted" | "portable" {
  if (!line.includes('"reasoning"') && !line.includes('"encrypted_content"')) return "portable";
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return "portable";
  }
  if (isRecord(record) && record.type === "response_item") {
    const payload = record.payload;
    if (isRecord(payload) && payload.type === "reasoning") return "reasoning";
  }
  return holdsEncryptedContent(record) ? "encrypted" : "portable";
}

function holdsEncryptedContent(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsEncryptedContent);
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([key, inner]) =>
    key === "encrypted_content"
      ? typeof inner === "string" && inner.length > 0
      : holdsEncryptedContent(inner),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The thread's rollout under `home`, relative to it, newest day first. */
async function findRollout(home: string, threadId: string): Promise<string | null> {
  const suffix = `-${threadId.toLowerCase()}.jsonl`;
  for (const day of await listDayFolders(home)) {
    for (const entry of await fs.readdir(path.join(home, day), { withFileTypes: true })) {
      const name = entry.name.toLowerCase();
      if (entry.isFile() && name.startsWith("rollout-") && name.endsWith(suffix))
        return path.join(day, entry.name);
    }
  }
  return null;
}

/** `sessions/<yyyy>/<mm>/<dd>` folders under `home`, relative to it, newest first. */
async function listDayFolders(home: string): Promise<string[]> {
  let folders = ["sessions"];
  for (let depth = 0; depth < 3; depth += 1) {
    const nested = await Promise.all(
      folders.map(async (folder) =>
        (await listDirectories(path.join(home, folder))).map((name) => path.join(folder, name)),
      ),
    );
    folders = nested.flat();
  }
  return folders;
}

async function listDirectories(folder: string): Promise<string[]> {
  const entries = await fs
    .readdir(folder, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
      throw error;
    });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted()
    .toReversed();
}

/** True when both paths reach one file, as they do through a linked folder. */
async function sameFile(first: string, second: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    fs.realpath(first).catch(() => null),
    fs.realpath(second).catch(() => null),
  ]);
  return a !== null && a === b;
}

async function resolveRoot(dir: string): Promise<string> {
  return await fs.realpath(dir).catch(() => path.resolve(dir));
}

async function entryKind(file: string): Promise<"file" | "other" | "missing"> {
  const stats = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  if (!stats) return "missing";
  return stats.isFile() ? "file" : "other";
}

async function endsWithNewline(file: string): Promise<boolean> {
  const handle = await fs.open(file, "r");
  try {
    const { size } = await handle.stat();
    if (size === 0) return true;
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    return last[0] === 0x0a;
  } finally {
    await handle.close();
  }
}

export interface CodexDeclaredProvider {
  provider: string | null;
  baseUrl: string | null;
}

const TOML_KEY = String.raw`(?:[\w-]+|"[^"\\]*"|'[^']*')`;
const TOML_DOTTED = String.raw`${TOML_KEY}(?:\s*\.\s*${TOML_KEY})*`;
const TOML_PAIR = new RegExp(String.raw`^(${TOML_DOTTED})\s*=\s*(.*)$`);
const TOML_HEADER = new RegExp(String.raw`^\[(\[?)\s*(${TOML_DOTTED})\s*\]\]?$`);
const TOML_STRING = /"(?:[^"\\]|\\.)*"|'[^']*'/g;
const TOML_COMMENT = /("(?:[^"\\]|\\.)*"|'[^']*')|#.*/g;
const TOML_TEXT = /^(?:"([^"\\]*)"|'([^']*)')$/;

/**
 * Where `config.toml` in a Codex home sends its threads: the `model_provider` it selects,
 * directly or through its `profile`, and that provider's `base_url`. No other value is kept. A
 * missing file declares nothing; null means the file cannot be read with certainty.
 */
export async function readCodexDeclaredProvider(
  home: string,
): Promise<CodexDeclaredProvider | null> {
  let text: string;
  try {
    text = await fs.readFile(path.join(home, "config.toml"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    return { provider: null, baseUrl: null };
  }
  const values = readCodexRouting(text);
  if (!values) return null;
  const profile = values.get("profile");
  const provider =
    (profile === undefined ? undefined : values.get(`profiles\0${profile}\0model_provider`)) ??
    values.get("model_provider") ??
    null;
  const baseUrl =
    provider === null ? null : (values.get(`model_providers\0${provider}\0base_url`) ?? null);
  return { provider, baseUrl };
}

/** The routing values a `config.toml` sets, keyed by their dotted path; null when unsure. */
function readCodexRouting(text: string): Map<string, string> | null {
  // A multi-line string may hold lines that look like settings.
  if (text.includes('"""') || text.includes("'''")) return null;
  const values = new Map<string, string>();
  let table: string[] | "skip" = [];
  let depth = 0;
  for (const raw of text.split(/\r?\n/)) {
    const code = raw.replace(TOML_COMMENT, (_match, literal?: string) => literal ?? "").trim();
    const brackets = code.replace(TOML_STRING, "");
    const opened = (brackets.match(/[[{]/g)?.length ?? 0) - (brackets.match(/[\]}]/g)?.length ?? 0);
    // Lines inside a value that spans several lines, such as an array, are not settings.
    if (depth > 0 || code === "") {
      depth += opened;
      continue;
    }
    const header = TOML_HEADER.exec(code);
    if (header) {
      const next = tomlTable(header[1] === "[", header[2]);
      if (next === "unsure") return null;
      table = next;
      continue;
    }
    const pair = TOML_PAIR.exec(code);
    const key = pair && tomlKeyParts(pair[1]);
    if (!pair || !key) return null;
    depth += opened;
    if (table === "skip") continue;
    const route = [...table, ...key];
    const kind = routingKey(route);
    if (kind === "unsure") return null;
    if (!kind) continue;
    const value = TOML_TEXT.exec(pair[2]);
    if (!value) return null;
    values.set(route.join("\0"), value[1] ?? value[2]);
  }
  return values;
}

/** The keys a table header opens; an array of tables never holds provider routing. */
function tomlTable(arrayOfTables: boolean, name: string): string[] | "skip" | "unsure" {
  const parts = tomlKeyParts(name);
  if (!parts) return "unsure";
  if (!arrayOfTables) return parts;
  return ROUTING_TABLES.has(parts[0]) ? "unsure" : "skip";
}

const ROUTING_TABLES = new Set(["profiles", "model_providers"]);

/** Whether a dotted path is one of the routing values read here. */
function routingKey(route: string[]): boolean | "unsure" {
  const [head, , field] = route;
  if (!ROUTING_TABLES.has(head)) {
    return route.length === 1 && (head === "profile" || head === "model_provider");
  }
  // A whole profile or provider written inline is not followed here.
  if (route.length < 3) return "unsure";
  return route.length === 3 && field === (head === "profiles" ? "model_provider" : "base_url");
}

/** A TOML key's dotted parts, unquoted; null for syntax this reader does not follow. */
function tomlKeyParts(key: string): string[] | null {
  const parts: string[] = [];
  const part = new RegExp(String.raw`\s*(?:([\w-]+)|"([^"\\]*)"|'([^']*)')\s*(\.|$)`, "y");
  for (let match = part.exec(key); match; match = part.exec(key)) {
    parts.push(match[1] ?? match[2] ?? match[3]);
    if (match[4] === "") return parts;
  }
  return null;
}
