import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

import {
  CLAUDE_SESSION_ID,
  lastClaudeReply,
  lastClaudeReplySettings,
} from "../providers/claude/transcript-settings.js";
import { parseRecord, tailLinesOf, widenTail } from "../providers/session-file-settings.js";
import { scanRecord, type RecordScanSpec } from "./record-scan.js";
import {
  openVerified,
  readAt,
  type FileIdentity,
  type SearchedFolder,
  type SkipReason,
  type VerifiedFile,
} from "./verified-file.js";
import {
  allowedWorkingFolderText,
  labelWorkingFolderText,
  type WorkingFolderCheck,
} from "./working-folder-check.js";

/**
 * Lists the conversations in a Claude Code `projects` folder that Vorteo does not control.
 * Only `<project>/<uuid>.jsonl` is read, each file through the verified
 * open, its start and end in bounded windows, at most four at a time. Nothing here logs, and
 * nothing leaves but the listing itself.
 */

export const CLAUDE_FOLDER_LIMITS = {
  projectFolders: 2000,
  entries: 20_000,
  conversations: 500,
  openAtOnce: 4,
  listingMs: 45_000,
  largestBytes: 64 * 1024 * 1024,
  stillOpenMs: 2 * 60 * 1000,
};

export type ClaudeFolderLimits = typeof CLAUDE_FOLDER_LIMITS;

/** Whether a conversation can be chosen, and why not. */
export type ListedStatus =
  | "ready"
  | "folder-missing"
  | "folder-outside"
  | "cannot-check"
  | "too-large"
  | "other-service"
  | "unknown-service"
  | "still-open";

/** What the copy must find again, by device and inode, for the listing token. */
export interface ListedRecord {
  project: string;
  projectFolder: FileIdentity;
  file: FileIdentity & { size: number; mtimeMs: number };
}

export interface ListedConversation {
  id: string;
  title: string | null;
  cwd: string;
  lastActivityAt: number;
  size: number;
  status: ListedStatus;
  record: ListedRecord;
  /** The working folder as found, when it was checked. */
  folder?: Extract<WorkingFolderCheck, { kind: "folder" }>;
  /** The model and reasoning level the last reply recorded; shown, never applied by itself. */
  recorded: { model: string | null; level: string | null };
  /** The Claude Code version the last record names, as text from the file. */
  claudeCodeVersion: string | null;
}

export type ListingSkip = SkipReason | "not-a-conversation";

export interface ClaudeFolderListing {
  conversations: ListedConversation[];
  skipped: Partial<Record<ListingSkip, number>>;
  /** Set when a cap or the deadline ended the walk early. */
  stopped: "folders" | "entries" | "time" | null;
  /** More conversations than the cap; only the newest are listed. */
  moreThanShown: boolean;
  /** How many conversations the cap left unread. */
  notShown: number;
}

export type ListClaudeFolderInput = {
  projects: SearchedFolder;
  now?: number;
  limits?: Partial<ClaudeFolderLimits>;
} & (
  | {
      /** This computer's own folder: each working folder is checked and must exist here. */
      workingFolders?: "check";
      /** The real home folder; working folders must lie inside it or under `/Volumes`. */
      home: string;
      checkFolder: (folder: string) => Promise<WorkingFolderCheck>;
    }
  | {
      /**
       * A copy from another computer: a working folder is only a label, never opened
       * or checked here, and its last activity is the last record's own time, which a copy keeps.
       */
      workingFolders: "label";
    }
);

const HEAD_WINDOWS = [64 * 1024, 1024 * 1024, 8 * 1024 * 1024];
const HEAD_SPEC: RecordScanSpec = {
  keys: new Set(["type", "sessionId", "cwd"]),
  nested: new Map([["message", new Set(["content"])]]),
  maxValueBytes: 4096,
};
const TITLE_CODE_POINTS = 80;
// Control characters, and characters that change the direction text is shown in.
const UNSHOWN = /[\p{Cc}؜‎‏‪-‮⁦-⁩]/gu;
// Anthropic's own API model ids. Bedrock and Vertex names, and other services' models, differ.
const FIRST_PARTY_MODEL = /^claude-[a-z0-9-]+$/;
const TRANSCRIPT = /^(.+)\.jsonl$/;

interface Head {
  sessionId: string;
  cwd: string;
  firstPrompt: string | null;
}

interface Tail {
  model: string | undefined;
  title: string | undefined;
  /** The last record's own time, in milliseconds. */
  lastTime: number | undefined;
  level: string | undefined;
  version: string | undefined;
}

interface Candidate {
  project: ProjectFolder;
  name: string;
  id: string;
  mtimeMs: number;
}

interface ProjectFolder extends FileIdentity {
  name: string;
  mtimeMs: number;
}

/** A title as it may be shown: no unshown characters, one line, at most 80 code points. */
export function cleanTitle(text: string | null | undefined): string | null {
  const shown = (text ?? "").replace(UNSHOWN, " ").replace(/\s+/g, " ").trim();
  return shown ? [...shown].slice(0, TITLE_CODE_POINTS).join("") : null;
}

function isBlank(bytes: Buffer): boolean {
  return bytes.every((byte) => byte === 0x20 || byte === 0x09 || byte === 0x0d);
}

/** The head found in one window, or "wider" when the window ended inside a record. */
function headIn(bytes: Buffer, whole: boolean): Head | "wider" | null {
  let firstPrompt: string | null = null;
  for (let start = 0; start < bytes.length; ) {
    const newline = bytes.indexOf(0x0a, start);
    const end = newline === -1 ? bytes.length : newline;
    const line = bytes.subarray(start, end);
    start = end + 1;
    if (isBlank(line)) continue;
    const scan = scanRecord(line, HEAD_SPEC);
    const values = scan?.values;
    if (values?.get("type") === "user") firstPrompt ??= values.get("message.content") ?? null;
    const sessionId = values?.get("sessionId");
    const cwd = values?.get("cwd");
    if (sessionId && cwd && !scan?.cut.has("cwd") && !scan?.cut.has("sessionId")) {
      return { sessionId, cwd, firstPrompt };
    }
    if (newline === -1 && !whole) return "wider";
  }
  return null;
}

/**
 * The id and working folder from the first record that carries both, read in widening windows
 * up to 8 MiB, with the first prompt for a title. Records are scanned, not built.
 */
async function readHead(file: VerifiedFile): Promise<Head | null> {
  for (const window of HEAD_WINDOWS) {
    const bytes = await readAt(file, 0, Math.min(window, file.size));
    const head = headIn(bytes, bytes.length >= file.size);
    if (head !== "wider") return head;
  }
  return null;
}

type SessionEntry = ReturnType<typeof parseRecord>;

function recordTime(entry: SessionEntry): number | undefined {
  if (typeof entry?.timestamp !== "string") return undefined;
  const time = Date.parse(entry.timestamp);
  return Number.isFinite(time) ? time : undefined;
}

function recordVersion(entry: SessionEntry): string | undefined {
  if (typeof entry?.version !== "string") return undefined;
  return cleanTitle(entry.version)?.slice(0, 32) ?? undefined;
}

function recordTitle(entry: SessionEntry): string | undefined {
  if (entry?.type === "custom-title" && typeof entry.customTitle === "string") {
    return entry.customTitle;
  }
  if (entry?.type === "ai-title" && typeof entry.aiTitle === "string") return entry.aiTitle;
  return undefined;
}

/** From the end: the latest title, the last record's own time and the version it names. */
function parseTail(lines: readonly string[]): Tail {
  let title: string | undefined;
  let lastTime: number | undefined;
  let version: string | undefined;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (title !== undefined && lastTime !== undefined && version !== undefined) break;
    const entry = parseRecord(lines[index] ?? "");
    lastTime ??= recordTime(entry);
    version ??= recordVersion(entry);
    title ??= recordTitle(entry);
  }
  return {
    model: lastClaudeReply(lines)?.model,
    title,
    lastTime,
    level: lastClaudeReplySettings(lines)?.thinkingOptionId,
    version,
  };
}

async function readEnds(file: VerifiedFile): Promise<{ head: Head | null; tail: Tail | null }> {
  const head = await readHead(file);
  const tail = await widenTail(
    (bytes) => tailLinesOf(file.handle, file.size, bytes),
    parseTail,
    (found) => found.model !== undefined,
  );
  return { head, tail };
}

function serviceStatus(model: string | undefined): ListedStatus | null {
  if (model === undefined) return "unknown-service";
  return FIRST_PARTY_MODEL.test(model) ? null : "other-service";
}

async function eachLimited<T>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await run(item!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

class Listing {
  readonly result: ClaudeFolderListing = {
    conversations: [],
    skipped: {},
    stopped: null,
    moreThanShown: false,
    notShown: 0,
  };
  private entries = 0;
  private readonly limits: ClaudeFolderLimits;
  private readonly now: number;
  private readonly deadline: number;

  constructor(private readonly input: ListClaudeFolderInput) {
    this.limits = { ...CLAUDE_FOLDER_LIMITS, ...input.limits };
    this.now = input.now ?? Date.now();
    this.deadline = Date.now() + this.limits.listingMs;
  }

  skip(reason: ListingSkip): void {
    this.result.skipped[reason] = (this.result.skipped[reason] ?? 0) + 1;
  }

  private outOfTime(): boolean {
    if (Date.now() <= this.deadline) return false;
    this.result.stopped = "time";
    return true;
  }

  /** Counts directory entries against the cap; returns how many of `count` may be visited. */
  private visit(count: number): number {
    const allowed = Math.max(0, Math.min(count, this.limits.entries - this.entries));
    this.entries += allowed;
    if (allowed < count) this.result.stopped = "entries";
    return allowed;
  }

  async projectFolders(): Promise<ProjectFolder[]> {
    const root = this.input.projects.real;
    const names = await readdir(root, { withFileTypes: true });
    const projects: ProjectFolder[] = [];
    for (const entry of names.slice(0, this.visit(names.length))) {
      if (!entry.name.startsWith("-")) continue;
      if (entry.isSymbolicLink()) {
        this.skip("link");
        continue;
      }
      if (!entry.isDirectory()) continue;
      const stats = await lstat(path.join(root, entry.name), { bigint: true }).catch(() => null);
      if (!stats?.isDirectory()) continue;
      const mtimeMs = Number(stats.mtimeMs);
      projects.push({ name: entry.name, dev: stats.dev, ino: stats.ino, mtimeMs });
    }
    projects.sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (projects.length > this.limits.projectFolders) this.result.stopped = "folders";
    return projects.slice(0, this.limits.projectFolders);
  }

  private async candidatesIn(project: ProjectFolder): Promise<Candidate[]> {
    const folder = path.join(this.input.projects.real, project.name);
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    const found: Candidate[] = [];
    // Side folders and memory folders are not entered.
    for (const entry of entries.slice(0, this.visit(entries.length))) {
      const id = TRANSCRIPT.exec(entry.name)?.[1];
      if (id === undefined) continue;
      if (!CLAUDE_SESSION_ID.test(id)) this.skip("not-a-conversation");
      else if (entry.isSymbolicLink()) this.skip("link");
      else if (!entry.isFile()) this.skip("not-a-file");
      else found.push({ project, name: entry.name, id, mtimeMs: 0 });
    }
    return found;
  }

  async candidates(projects: readonly ProjectFolder[]): Promise<Candidate[]> {
    const all: Candidate[] = [];
    for (const project of projects) {
      if (this.result.stopped === "entries" || this.outOfTime()) break;
      all.push(...(await this.candidatesIn(project)));
    }
    for (const candidate of all) {
      const file = path.join(this.input.projects.real, candidate.project.name, candidate.name);
      const stats = await lstat(file).catch(() => null);
      candidate.mtimeMs = stats?.mtimeMs ?? 0;
    }
    all.sort((a, b) => b.mtimeMs - a.mtimeMs);
    this.result.moreThanShown = all.length > this.limits.conversations;
    this.result.notShown = Math.max(0, all.length - this.limits.conversations);
    return all.slice(0, this.limits.conversations);
  }

  async read(candidate: Candidate): Promise<void> {
    if (this.outOfTime()) return;
    const { project } = candidate;
    const opened = await openVerified(
      this.input.projects,
      [project.name, candidate.name],
      [project],
    );
    if ("skipped" in opened) {
      this.skip(opened.skipped);
      return;
    }
    const { file } = opened;
    let ends: Awaited<ReturnType<typeof readEnds>>;
    try {
      ends = await readEnds(file);
    } finally {
      await file.handle.close();
    }
    if (ends.head?.sessionId !== candidate.id) {
      this.skip("not-a-conversation");
      return;
    }
    const listed: ListedConversation = {
      id: candidate.id,
      title: cleanTitle(ends.tail?.title ?? ends.head.firstPrompt),
      cwd: ends.head.cwd,
      lastActivityAt:
        this.input.workingFolders === "label"
          ? (ends.tail?.lastTime ?? file.mtimeMs)
          : file.mtimeMs,
      size: file.size,
      status: "ready",
      recorded: {
        model: ends.tail?.model ? (cleanTitle(ends.tail.model)?.slice(0, 64) ?? null) : null,
        level: ends.tail?.level ?? null,
      },
      claudeCodeVersion: ends.tail?.version ?? null,
      record: {
        project: project.name,
        projectFolder: { dev: project.dev, ino: project.ino },
        file: { dev: file.dev, ino: file.ino, size: file.size, mtimeMs: file.mtimeMs },
      },
    };
    await this.settleStatus(listed, ends.tail?.model);
    this.result.conversations.push(listed);
  }

  private earlyStatus(listed: ListedConversation, model: string | undefined): ListedStatus | null {
    const allowed =
      this.input.workingFolders === "label"
        ? labelWorkingFolderText(listed.cwd)
        : allowedWorkingFolderText(listed.cwd, this.input.home);
    if (!allowed) return "folder-outside";
    if (listed.size > this.limits.largestBytes) return "too-large";
    return serviceStatus(model);
  }

  /** The first reason it cannot be chosen; the folder is checked only when nothing else stops it. */
  private async settleStatus(listed: ListedConversation, model: string | undefined): Promise<void> {
    const early = this.earlyStatus(listed, model);
    if (early) {
      listed.status = early;
      return;
    }
    // A label from another computer is never looked up here.
    if (this.input.workingFolders === "label") return;
    const folder = await this.input.checkFolder(listed.cwd);
    if (folder.kind !== "folder") {
      listed.status = folder.kind === "missing" ? "folder-missing" : "cannot-check";
      return;
    }
    listed.folder = folder;
    if (!allowedWorkingFolderText(folder.real, this.input.home)) listed.status = "folder-outside";
    else if (this.now - listed.lastActivityAt < this.limits.stillOpenMs)
      listed.status = "still-open";
  }
}

export async function listClaudeFolder(input: ListClaudeFolderInput): Promise<ClaudeFolderListing> {
  const listing = new Listing(input);
  const projects = await listing.projectFolders();
  const candidates = await listing.candidates(projects);
  const limit = input.limits?.openAtOnce ?? CLAUDE_FOLDER_LIMITS.openAtOnce;
  await eachLimited(candidates, limit, (candidate) => listing.read(candidate));
  listing.result.conversations.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return listing.result;
}
