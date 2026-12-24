import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, link, rmdir, statfs, unlink, type FileHandle } from "node:fs/promises";
import path from "node:path";

import { claudeProjectFolderName } from "../providers/claude/project-dir.js";
import type { ListedRecord } from "./claude-folder-reader.js";
import {
  ClaudeTranscriptRebuilder,
  isFolderImportFirstLine,
  isRebuiltRecord,
  BrokenChainError,
  UnreadableTranscriptError,
  type RebuiltTranscript,
} from "./claude-transcript-rebuild.js";
import {
  openVerified,
  sameIdentity,
  skipReasonOf,
  type FileIdentity,
  type SearchedFolder,
  type VerifiedFile,
} from "./verified-file.js";

/**
 * Brings one listed Claude Code conversation into a receiving account, rebuilt by an allow-list
 * writer. The source transcript is read only through its verified
 * descriptor and strictly, line by line; the copy is not the source's bytes but the conversation
 * rebuilt by `ClaudeTranscriptRebuilder`, which keeps only allow-listed user and assistant records
 * and fields and counts everything else by kind. The side folder (sub-agent transcripts and stored
 * tool output) and rewind checkpoints are never read or copied. The copy is written owner-only
 * under a staged name, read back and checked, and linked into place last, never over an existing file.
 */

export const CLAUDE_COPY_LIMITS = {
  longestLineBytes: 32 * 1024 * 1024,
  transcriptBytes: 64 * 1024 * 1024,
  spareBytes: 2 * 1024 * 1024 * 1024,
  copyMs: 120_000,
};

export type ClaudeCopyLimits = typeof CLAUDE_COPY_LIMITS;

/** Why a conversation was not copied. Fixed codes; nothing names a path. */
export type CopyRefusal =
  | "changed"
  | "too-large"
  | "long-line"
  | "unreadable-record"
  | "broken-chain"
  | "no-conversation"
  | "no-space"
  | "already-there"
  | "not-identical"
  | "time";

interface Created extends FileIdentity {
  path: string;
}

/** What a copy made, so a failed import can remove exactly that and nothing else. */
export interface ClaudeCopy {
  transcript: Created;
  /** The project folder, when the copy made it. */
  projectFolder: Created | null;
  /** What the rebuild left out, by kind only. */
  leftOut: Record<string, number>;
  /** How many records the copy holds. */
  records: number;
  /** SHA-256 of the source transcript's bytes as read. */
  sourceSha256: string;
}

export interface CopyClaudeConversationInput {
  projects: SearchedFolder;
  id: string;
  record: ListedRecord;
  /** The receiving account's Claude Code folder, one of Vorteo's own. */
  targetConfigDir: string;
  /** The chosen folder's real path on the Host. */
  workingFolder: string;
  limits?: Partial<ClaudeCopyLimits>;
}

export type ClaudeCopyResult = { copied: ClaudeCopy } | { refused: CopyRefusal };
export type ClaudeCheckResult =
  | { checked: { leftOut: Record<string, number>; records: number } }
  | { refused: CopyRefusal };

class Refused extends Error {
  readonly code: CopyRefusal;

  constructor(code: CopyRefusal) {
    super(code);
    this.code = code;
  }
}

const CHUNK_BYTES = 1024 * 1024;
const STAGED_FILE = constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;

/** The lines of the first `size` bytes of an open file, each with its newline. */
async function* linesOf(handle: FileHandle, size: number, longest: number): AsyncGenerator<Buffer> {
  let parts: Buffer[] = [];
  let pending = 0;
  for (let position = 0; position < size; ) {
    const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, size - position));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
    if (bytesRead === 0) throw new Refused("changed");
    position += bytesRead;
    let start = 0;
    for (let end = chunk.indexOf(0x0a, 0); end !== -1 && end < bytesRead; ) {
      parts.push(chunk.subarray(start, end + 1));
      if (pending + end + 1 - start > longest) throw new Refused("long-line");
      yield Buffer.concat(parts);
      parts = [];
      pending = 0;
      start = end + 1;
      end = chunk.indexOf(0x0a, start);
    }
    if (start < bytesRead) {
      parts.push(chunk.subarray(start, bytesRead));
      pending += bytesRead - start;
      if (pending > longest) throw new Refused("long-line");
    }
  }
  if (pending > 0) yield Buffer.concat(parts);
}

/** The source opened again and found as it was listed. */
async function openListed(input: Pick<CopyClaudeConversationInput, "projects" | "id" | "record">) {
  const { record, id, projects } = input;
  const opened = await openVerified(
    projects,
    [record.project, `${id}.jsonl`],
    [record.projectFolder],
  );
  if ("skipped" in opened) throw new Refused("changed");
  const { file } = opened;
  const same =
    sameIdentity(file, record.file) &&
    file.size === record.file.size &&
    file.mtimeMs === record.file.mtimeMs;
  if (!same) {
    await file.handle.close();
    throw new Refused("changed");
  }
  return file;
}

/** Reads the whole source strictly and rebuilds it; the source must not change meanwhile. */
async function rebuildFrom(
  source: VerifiedFile,
  target: { sessionId: string; cwd: string },
  limits: ClaudeCopyLimits,
): Promise<{ rebuilt: RebuiltTranscript; sourceSha256: string }> {
  if (source.size > limits.transcriptBytes) throw new Refused("too-large");
  const deadline = Date.now() + limits.copyMs;
  const hash = createHash("sha256");
  const rebuilder = new ClaudeTranscriptRebuilder(target);
  try {
    for await (const line of linesOf(source.handle, source.size, limits.longestLineBytes)) {
      if (Date.now() > deadline) throw new Refused("time");
      hash.update(line);
      rebuilder.add(line);
    }
  } catch (error) {
    if (error instanceof UnreadableTranscriptError) throw new Refused("unreadable-record");
    throw error;
  }
  const after = await source.handle.stat({ bigint: true });
  if (Number(after.size) !== source.size || Number(after.mtimeMs) !== source.mtimeMs) {
    throw new Refused("changed");
  }
  let rebuilt: ReturnType<ClaudeTranscriptRebuilder["finish"]>;
  try {
    rebuilt = rebuilder.finish();
  } catch (error) {
    if (error instanceof BrokenChainError) throw new Refused("broken-chain");
    throw error;
  }
  if (!rebuilt) throw new Refused("no-conversation");
  return { rebuilt, sourceSha256: hash.digest("hex") };
}

function refusalOf(error: unknown): CopyRefusal {
  // A file that went away or turned into a link while it was read was not the listed one.
  if (skipReasonOf(error)) return "changed";
  if (error instanceof Refused) return error.code;
  throw error;
}

/**
 * Reads and rebuilds a listed conversation without writing anything: what a dry run shows the
 * owner, including what would be left out.
 */
export async function checkClaudeConversation(
  input: Omit<CopyClaudeConversationInput, "targetConfigDir">,
): Promise<ClaudeCheckResult> {
  const limits = { ...CLAUDE_COPY_LIMITS, ...input.limits };
  let source: VerifiedFile | null = null;
  try {
    source = await openListed(input);
    const { rebuilt } = await rebuildFrom(
      source,
      { sessionId: input.id, cwd: input.workingFolder },
      limits,
    );
    return { checked: { leftOut: rebuilt.leftOut, records: rebuilt.lines.length } };
  } catch (error) {
    return { refused: refusalOf(error) };
  } finally {
    await source?.handle.close();
  }
}

async function identityAt(target: string): Promise<Created> {
  const stats = await lstat(target, { bigint: true });
  return { path: target, dev: stats.dev, ino: stats.ino };
}

async function exists(target: string): Promise<boolean> {
  return (await lstat(target).catch(() => null)) !== null;
}

/** Makes the receiving project folder when needed; says whether this copy made it. */
async function projectFolder(target: string): Promise<Created | null> {
  if (await exists(target)) return null;
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await mkdir(target, { mode: 0o700 });
  return await identityAt(target);
}

/** Writes the copy, then reads it back: the same bytes, and every line one Vorteo wrote. */
async function writeAndCheck(
  staged: string,
  lines: readonly string[],
  expected: { sessionId: string; cwd: string },
): Promise<void> {
  const bytes = Buffer.from(lines.join(""), "utf8");
  const written = await open(staged, STAGED_FILE, 0o600);
  try {
    for (let done = 0; done < bytes.length; ) {
      const { bytesWritten } = await written.write(bytes, done, bytes.length - done, done);
      done += bytesWritten;
    }
    await written.sync();
    const back = Buffer.alloc(bytes.length + 1);
    const { bytesRead } = await written.read(back, 0, back.length, 0);
    if (bytesRead !== bytes.length || !back.subarray(0, bytesRead).equals(bytes)) {
      throw new Refused("not-identical");
    }
  } finally {
    await written.close();
  }
  const [first, ...records] = lines;
  if (first === undefined || !isFolderImportFirstLine(first)) throw new Refused("not-identical");
  let parentUuid: string | null = null;
  for (const line of records) {
    const uuid = isRebuiltRecord(line, { ...expected, parentUuid });
    if (uuid === null) throw new Refused("not-identical");
    parentUuid = uuid;
  }
}

/**
 * Publishes a staged copy at its final name. Refuses with "already-there" when that name exists,
 * whoever wrote it.
 */
export async function publishCopy(staged: string, target: string): Promise<void> {
  // A hard link never replaces an existing name, unlike rename.
  try {
    await link(staged, target);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new Refused("already-there");
    }
    throw error;
  }
  await unlink(staged);
}
export async function copyClaudeConversation(
  input: CopyClaudeConversationInput,
): Promise<ClaudeCopyResult> {
  const limits = { ...CLAUDE_COPY_LIMITS, ...input.limits };
  const targetProject = path.join(
    input.targetConfigDir,
    "projects",
    claudeProjectFolderName(input.workingFolder),
  );
  const targetTranscript = path.join(targetProject, `${input.id}.jsonl`);
  const target = { sessionId: input.id, cwd: input.workingFolder };
  let madeProject: Created | null = null;
  let staged: string | null = null;
  let source: VerifiedFile | null = null;
  try {
    source = await openListed(input);
    const { rebuilt, sourceSha256 } = await rebuildFrom(source, target, limits);
    const space = await statfs(input.targetConfigDir);
    if (space.bavail * space.bsize < source.size + limits.spareBytes) throw new Refused("no-space");
    if ((await exists(targetTranscript)) || (await exists(path.join(targetProject, input.id)))) {
      throw new Refused("already-there");
    }
    madeProject = await projectFolder(targetProject);
    staged = path.join(targetProject, `.${input.id}.jsonl.vorteo-stage-${randomUUID()}`);
    await writeAndCheck(staged, rebuilt.lines, target);
    if (await exists(targetTranscript)) throw new Refused("already-there");
    await publishCopy(staged, targetTranscript);
    staged = null;
    return {
      copied: {
        transcript: await identityAt(targetTranscript),
        projectFolder: madeProject,
        leftOut: rebuilt.leftOut,
        records: rebuilt.lines.length,
        sourceSha256,
      },
    };
  } catch (error) {
    if (staged) await unlink(staged).catch(() => undefined);
    await removeIfEmpty(madeProject);
    return { refused: refusalOf(error) };
  } finally {
    await source?.handle.close();
  }
}

async function removeIfEmpty(folder: Created | null): Promise<void> {
  if (!folder) return;
  const now = await lstat(folder.path, { bigint: true }).catch(() => null);
  if (now && sameIdentity(now, folder)) await rmdir(folder.path).catch(() => undefined);
}

/**
 * Removes what a copy made, when no thread was created from it. Each item is removed
 * only while it is still the one the copy made, by device and inode; nothing that existed before
 * the copy is touched.
 */
export async function removeUncreatedCopy(copy: ClaudeCopy): Promise<void> {
  const transcript = await lstat(copy.transcript.path, { bigint: true }).catch(() => null);
  if (transcript?.isFile() && sameIdentity(transcript, copy.transcript)) {
    await unlink(copy.transcript.path);
  }
  await removeIfEmpty(copy.projectFolder);
}
