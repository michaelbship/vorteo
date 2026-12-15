import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { DevDockerArchiveIn, DevDockerCommand } from "./dev-environment-docker.js";
import { DevEnvironmentConflict, type DevContainerTarget } from "./dev-environment-state.js";

/**
 * Keeps the legacy Dev service from ever starting when the Host starts a stopped Dev container
 * to convert it. A booting legacy daemon rewrites conversation records within a few seconds
 * (the owner's too, for example to mark them closed), and those records are in the migration
 * digest, so stopping the service after the start is a race the conversion can lose. `docker
 * cp` works on a stopped container: the supervisor config is copied out, `autostart=false` is
 * set for the legacy program only, and it is copied back before the start.
 *
 * The original bytes are kept under the Host state directory with a journal, so a failed
 * conversion, or a Host restart in the middle of one, puts the container's config back exactly.
 */

/** Where a Dev image keeps its supervisor config, in the order they are tried. */
export const KNOWN_SUPERVISOR_CONFS = [
  "/etc/personal-tailscale/supervisord.conf",
  "/etc/supervisor/supervisord.conf",
] as const;

const LEGACY_SECTION = "program:paseo";

const JournalSchema = z.object({
  containerId: z.string().regex(/^[a-f0-9]{64}$/),
  confPath: z.enum(KNOWN_SUPERVISOR_CONFS),
  originalSha256: z.string().regex(/^[a-f0-9]{64}$/),
  editedSha256: z.string().regex(/^[a-f0-9]{64}$/),
  /** The file's permission bits in the container, reproduced on every copy back. */
  mode: z.number().int().min(0).max(0o7777),
  at: z.string(),
});
export type LegacyAutostartJournal = z.infer<typeof JournalSchema>;

function workDir(stateDir: string): string {
  return path.join(stateDir, "dev-conversion");
}
function journalPath(stateDir: string): string {
  return path.join(workDir(stateDir), "legacy-autostart.json");
}
function originalPath(stateDir: string): string {
  return path.join(workDir(stateDir), "supervisord.conf.original");
}
function failurePath(stateDir: string): string {
  return path.join(workDir(stateDir), "restore-failure.txt");
}
function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Sets `autostart=false` in the one `[program:paseo]` section, touching nothing else. Sections
 * are found by their header lines, never by a pattern that could span two of them. Throws when
 * the section is missing or appears more than once.
 */
export function disableLegacyAutostartInConf(conf: string): string {
  const newline = conf.includes("\r\n") ? "\r\n" : "\n";
  const lines = conf.split(/\r?\n/);
  const headers: Array<{ index: number; name: string }> = [];
  lines.forEach((line, index) => {
    // Supervisor's INI rules: a section header may carry an inline comment after whitespace.
    const header = /^\[([^\]]+)\](?:\s+[;#].*)?$/.exec(line.trim());
    if (header) headers.push({ index, name: header[1]!.trim() });
  });
  const legacy = headers.filter((header) => header.name === LEGACY_SECTION);
  if (legacy.length !== 1)
    throw new DevEnvironmentConflict(
      legacy.length === 0
        ? "The Dev container's supervisor config has no legacy Dev service to disable."
        : "The Dev container's supervisor config defines the legacy Dev service more than once.",
    );
  const start = legacy[0]!.index;
  const next = headers.find((header) => header.index > start);
  const end = next ? next.index : lines.length;
  let replaced = false;
  for (let index = start + 1; index < end; index += 1) {
    if (/^\s*autostart\s*=/.test(lines[index]!)) {
      lines[index] = "autostart=false";
      replaced = true;
    }
  }
  if (!replaced) lines.splice(start + 1, 0, "autostart=false");
  return lines.join(newline);
}

async function journalExists(stateDir: string): Promise<boolean> {
  return readFile(journalPath(stateDir)).then(
    () => true,
    () => false,
  );
}

/**
 * Why the saved original cannot be put back, checked on the Host alone; null when it can, or
 * when nothing is journaled. Lets the owner be told before any request depends on it.
 */
export async function legacyAutostartRestoreProblem(stateDir: string): Promise<string | null> {
  if (!(await journalExists(stateDir))) return null;
  const journal = await readLegacyAutostartJournal(stateDir);
  if (!journal) return "the record of the change is unreadable";
  const original = await readFile(originalPath(stateDir)).catch(() => null);
  if (!original) return "the saved original is missing";
  if (sha256(original) !== journal.originalSha256) return "the saved original changed";
  // A restore that Docker refused or that could not be verified, recorded when it happened.
  return readFile(failurePath(stateDir), "utf8").then(
    (text) => text.trim() || null,
    () => null,
  );
}

export async function readLegacyAutostartJournal(
  stateDir: string,
): Promise<LegacyAutostartJournal | null> {
  try {
    return JournalSchema.parse(JSON.parse(await readFile(journalPath(stateDir), "utf8")));
  } catch {
    return null;
  }
}

/** Durable write: the bytes are on disk under their final name before this returns. */
async function writeDurably(file: string, bytes: Buffer | string): Promise<void> {
  const temporary = `${file}.${process.pid}.tmp`;
  const handle = await open(temporary, "w", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
  const directory = await open(path.dirname(file), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

/**
 * What the config is inside the stopped container, read from the header of the archive that
 * `docker cp <container>:<path> -` writes: its type, permission bits and owner. Returns null
 * when the path does not exist.
 */
async function readConfFacts(
  target: DevContainerTarget,
  run: DevDockerCommand,
  confPath: string,
): Promise<{ regularFile: boolean; mode: number; uid: number; gid: number } | null> {
  let archive: string;
  try {
    archive = await run(target, ["cp", `${target.containerId}:${confPath}`, "-"]);
  } catch {
    return null;
  }
  // POSIX tar header: mode at 100, uid at 108, gid at 116 (octal text), type flag at 156.
  const octal = (offset: number) => Number.parseInt(archive.slice(offset, offset + 8), 8);
  const type = archive.charAt(156);
  // An extended header (pax or GNU long name) comes before the file's own; it is not read.
  if ("xgLK".includes(type) && type !== "")
    throw new DevEnvironmentConflict(
      "Docker described the Dev container's supervisor config with an archive header Vorteo does not read; conversion was not attempted.",
    );
  const [mode, uid, gid] = [octal(100), octal(108), octal(116)];
  if (![mode, uid, gid].every(Number.isFinite))
    throw new DevEnvironmentConflict(
      "The Dev container's supervisor config could not be examined; conversion was not attempted.",
    );
  return {
    regularFile: type === "0" || type === "\0" || type === "",
    mode: mode & 0o7777,
    uid,
    gid,
  };
}

async function copyOut(
  target: DevContainerTarget,
  run: DevDockerCommand,
  confPath: string,
  dest: string,
): Promise<Buffer | null> {
  await rm(dest, { force: true });
  try {
    await run(target, ["cp", `${target.containerId}:${confPath}`, dest]);
    return await readFile(dest);
  } catch {
    return null;
  } finally {
    await rm(dest, { force: true });
  }
}

/** A tar archive holding one regular file owned by root, with the given permission bits. */
export function rootOwnedArchive(name: string, bytes: Buffer, mode: number): Buffer {
  const header = Buffer.alloc(512, 0);
  const text = (value: string, offset: number, width: number) =>
    header.write(value.slice(0, width), offset, "utf8");
  const octal = (value: number, offset: number, width: number) =>
    text(`${value.toString(8).padStart(width - 1, "0")}\0`, offset, width);
  text(name, 0, 100);
  octal(mode & 0o7777, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(bytes.length, 124, 12);
  octal(Math.floor(Date.now() / 1000), 136, 12);
  header.fill(" ", 148, 156);
  text("0", 156, 1);
  text("ustar\0", 257, 6);
  text("00", 263, 2);
  text("root", 265, 32);
  text("root", 297, 32);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  text(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  const padding = Buffer.alloc((512 - (bytes.length % 512)) % 512, 0);
  return Buffer.concat([header, bytes, padding, Buffer.alloc(1024, 0)]);
}

/**
 * Writes the config into the container as root with the recorded permission bits. A plain
 * `docker cp` of a Host file would leave it owned by the Host user's numeric id.
 */
async function copyIn(
  target: DevContainerTarget,
  archiveIn: DevDockerArchiveIn,
  confPath: string,
  bytes: Buffer,
  mode: number,
): Promise<void> {
  await archiveIn(
    target,
    target.containerId,
    `${path.posix.dirname(confPath)}/`,
    rootOwnedArchive(path.posix.basename(confPath), bytes, mode),
  );
}

/** Refuses a config that lives on a mount: editing it would reach outside the container. */
async function assertConfNotMounted(
  target: DevContainerTarget,
  run: DevDockerCommand,
  confPath: string,
): Promise<void> {
  const raw = await run(target, [
    "container",
    "inspect",
    "--format",
    "{{json .Mounts}}",
    target.containerId,
  ]);
  const mounts = z
    .array(z.object({ Destination: z.string().optional() }))
    .nullable()
    .parse(JSON.parse(raw || "null"));
  for (const mount of mounts ?? []) {
    const destination = mount.Destination?.replace(/\/+$/, "");
    if (destination && (confPath === destination || confPath.startsWith(`${destination}/`)))
      throw new DevEnvironmentConflict(
        `The Dev container's supervisor config is on a mount (${destination}); Vorteo does not edit it there. Conversion was not attempted.`,
      );
  }
}

/**
 * Disables the legacy service's autostart in a stopped container, journaling the original first.
 * Refuses, before anything is started, when no known config exists, the config is on a mount,
 * the legacy section is missing or duplicated, or the edit cannot be verified.
 */
export async function disableLegacyAutostart(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  archiveIn: DevDockerArchiveIn;
  stateDir: string;
}): Promise<LegacyAutostartJournal> {
  const { target, run, archiveIn, stateDir } = input;
  await mkdir(workDir(stateDir), { recursive: true, mode: 0o700 });
  const scratch = path.join(workDir(stateDir), "supervisord.conf.scratch");
  // One edit at a time: a journal means an earlier edit was never undone, and editing again
  // would save the already-edited file as "the original".
  if (await journalExists(stateDir))
    throw new DevEnvironmentConflict(
      "An earlier conversion's change to the Dev container's supervisor config has not been undone yet; conversion was not attempted.",
    );
  let confPath: (typeof KNOWN_SUPERVISOR_CONFS)[number] | undefined;
  let facts: Awaited<ReturnType<typeof readConfFacts>> = null;
  for (const candidate of KNOWN_SUPERVISOR_CONFS) {
    facts = await readConfFacts(target, run, candidate);
    if (facts) {
      confPath = candidate;
      break;
    }
  }
  const unreadable = new DevEnvironmentConflict(
    "Could not read the Dev container's supervisor config; conversion was not attempted and the container was not started.",
  );
  if (!confPath || !facts) throw unreadable;
  // A link could lead onto a mount, and a file not owned by root could not be put back as it
  // was: both are refused instead of guessed at.
  if (!facts.regularFile)
    throw new DevEnvironmentConflict(
      "The Dev container's supervisor config is not a regular file (it may be a link); Vorteo does not edit it. Conversion was not attempted.",
    );
  if (facts.uid !== 0 || facts.gid !== 0)
    throw new DevEnvironmentConflict(
      "The Dev container's supervisor config is not owned by root, so Vorteo could not restore it exactly. Conversion was not attempted.",
    );
  const original = await copyOut(target, run, confPath, scratch);
  if (!original) throw unreadable;
  await assertConfNotMounted(target, run, confPath);
  const edited = Buffer.from(disableLegacyAutostartInConf(original.toString("utf8")), "utf8");
  const journal: LegacyAutostartJournal = {
    containerId: target.containerId,
    confPath,
    originalSha256: sha256(original),
    editedSha256: sha256(edited),
    mode: facts.mode,
    at: new Date().toISOString(),
  };
  // Original and journal are on disk, synced, before the container's file changes.
  await writeDurably(originalPath(stateDir), original);
  await writeDurably(journalPath(stateDir), JSON.stringify(journal));
  await copyIn(target, archiveIn, confPath, edited, facts.mode);
  const written = await copyOut(target, run, confPath, scratch);
  if (!written || sha256(written) !== journal.editedSha256) {
    const restored = await restoreLegacyAutostart({ target, run, archiveIn, stateDir });
    throw new DevEnvironmentConflict(
      `The Dev container's supervisor config could not be updated; the container was not started.${restored.ok ? "" : ` ${restored.detail}`}`,
    );
  }
  return journal;
}

/**
 * Puts the original supervisor config back, byte for byte, and clears the journal. A no-op when
 * nothing is journaled for this container. Never throws: the caller is reporting a failure.
 */
export async function restoreLegacyAutostart(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  archiveIn: DevDockerArchiveIn;
  stateDir: string;
}): Promise<{ ok: boolean; detail: string }> {
  const { target, run, archiveIn, stateDir } = input;
  const journal = await readLegacyAutostartJournal(stateDir);
  const failed = async (why: string) => {
    // Remembered, so the owner is offered the way out before the next attempt, not after it.
    await writeDurably(failurePath(stateDir), why).catch(() => {});
    return {
      ok: false,
      detail: `The Dev container's supervisor config could not be restored (${why}): its legacy Dev service will not start by itself until this is repaired.`,
    };
  };
  if (!journal) {
    return (await journalExists(stateDir))
      ? failed("the record of the change is unreadable")
      : { ok: true, detail: "" };
  }
  if (journal.containerId !== target.containerId)
    return failed("the record names a different container");
  const original = await readFile(originalPath(stateDir)).catch(() => null);
  if (!original) return failed("the saved original is missing");
  if (sha256(original) !== journal.originalSha256) return failed("the saved original changed");
  const scratch = path.join(workDir(stateDir), "supervisord.conf.scratch");
  try {
    await copyIn(target, archiveIn, journal.confPath, original, journal.mode);
  } catch {
    return failed("Docker did not accept the copy");
  }
  const written = await copyOut(target, run, journal.confPath, scratch);
  if (!written || sha256(written) !== journal.originalSha256)
    return failed("the copy could not be verified");
  await rm(failurePath(stateDir), { force: true });
  await clearLegacyAutostartJournal(stateDir);
  return { ok: true, detail: "" };
}

/** After a completed conversion the edit is permanent: forget the original. */
export async function clearLegacyAutostartJournal(stateDir: string): Promise<void> {
  await rm(journalPath(stateDir), { force: true });
  await rm(originalPath(stateDir), { force: true });
  await rm(failurePath(stateDir), { force: true });
}

/**
 * The owner chose to keep the edited config because the original cannot be put back. The record
 * is cleared, but the only saved copy of the original is kept under a dated name, never deleted.
 * Returns where it was kept, or null when there was none.
 */
export async function abandonLegacyAutostartRestore(stateDir: string): Promise<string | null> {
  const kept = path.join(workDir(stateDir), `supervisord.conf.original.kept-${Date.now()}`);
  const moved = await rename(originalPath(stateDir), kept).then(
    () => kept,
    () => null,
  );
  await rm(journalPath(stateDir), { force: true });
  await rm(failurePath(stateDir), { force: true });
  return moved;
}

/**
 * Removes a Node worker block left in a stopped container's supervisor config by a conversion
 * that never finished, so the worker cannot start with the container before the migration has
 * been verified again. A config without the block is left alone.
 */
export async function removeWorkerBlockFromStoppedContainer(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  archiveIn: DevDockerArchiveIn;
  stateDir: string;
}): Promise<void> {
  const { target, run, archiveIn, stateDir } = input;
  await mkdir(workDir(stateDir), { recursive: true, mode: 0o700 });
  const scratch = path.join(workDir(stateDir), "supervisord.conf.scratch");
  for (const confPath of KNOWN_SUPERVISOR_CONFS) {
    const facts = await readConfFacts(target, run, confPath);
    if (!facts) continue;
    const current = await copyOut(target, run, confPath, scratch);
    // The file is there but could not be read: a worker entry may be in it, so nothing starts.
    if (!current)
      throw new DevEnvironmentConflict(
        "The Dev container's supervisor config could not be read to check for a leftover Node worker entry; conversion was not attempted.",
      );
    const text = current.toString("utf8");
    const stripped = text.replace(/\n?# BEGIN VORTEO-WORKER[\s\S]*?# END VORTEO-WORKER\n?/g, "\n");
    if (stripped === text) return;
    const next = Buffer.from(`${stripped.trimEnd()}\n`, "utf8");
    await copyIn(target, archiveIn, confPath, next, facts.mode);
    const written = await copyOut(target, run, confPath, scratch);
    if (!written || sha256(written) !== sha256(next))
      throw new DevEnvironmentConflict(
        "A Node worker entry left in the Dev container's supervisor config could not be removed; conversion was not attempted.",
      );
    return;
  }
}
