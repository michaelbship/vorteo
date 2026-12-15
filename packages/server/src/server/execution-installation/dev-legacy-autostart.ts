import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { DevDockerCommand } from "./dev-environment-docker.js";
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
    const header = /^\[([^\]]+)\]\s*$/.exec(line.trim());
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

export async function readLegacyAutostartJournal(
  stateDir: string,
): Promise<LegacyAutostartJournal | null> {
  try {
    return JournalSchema.parse(JSON.parse(await readFile(journalPath(stateDir), "utf8")));
  } catch {
    return null;
  }
}

async function copyOut(
  target: DevContainerTarget,
  run: DevDockerCommand,
  confPath: string,
  dest: string,
): Promise<Buffer | null> {
  await rm(dest, { force: true });
  try {
    // -L: copy the file a symlinked config points at, not the link.
    await run(target, ["cp", "-L", `${target.containerId}:${confPath}`, dest]);
    return await readFile(dest);
  } catch {
    return null;
  } finally {
    await rm(dest, { force: true });
  }
}

async function copyIn(
  target: DevContainerTarget,
  run: DevDockerCommand,
  confPath: string,
  bytes: Buffer,
  scratch: string,
): Promise<void> {
  // The file lands owned by root with these mode bits, which is how supervisor's own config is
  // installed and how the conversion's later edit leaves it.
  await writeFile(scratch, bytes, { mode: 0o644 });
  await chmod(scratch, 0o644);
  try {
    await run(target, ["cp", scratch, `${target.containerId}:${confPath}`]);
  } finally {
    await rm(scratch, { force: true });
  }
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
  stateDir: string;
}): Promise<LegacyAutostartJournal> {
  const { target, run, stateDir } = input;
  await mkdir(workDir(stateDir), { recursive: true, mode: 0o700 });
  const scratch = path.join(workDir(stateDir), "supervisord.conf.scratch");
  let confPath: (typeof KNOWN_SUPERVISOR_CONFS)[number] | undefined;
  let original: Buffer | null = null;
  for (const candidate of KNOWN_SUPERVISOR_CONFS) {
    original = await copyOut(target, run, candidate, scratch);
    if (original) {
      confPath = candidate;
      break;
    }
  }
  if (!confPath || !original)
    throw new DevEnvironmentConflict(
      "Could not read the Dev container's supervisor config; conversion was not attempted and the container was not started.",
    );
  await assertConfNotMounted(target, run, confPath);
  const edited = Buffer.from(disableLegacyAutostartInConf(original.toString("utf8")), "utf8");
  const journal: LegacyAutostartJournal = {
    containerId: target.containerId,
    confPath,
    originalSha256: sha256(original),
    editedSha256: sha256(edited),
    at: new Date().toISOString(),
  };
  // Original and journal are durable before the container's file changes.
  await writeFile(originalPath(stateDir), original, { mode: 0o600 });
  await writeFile(journalPath(stateDir), JSON.stringify(journal), { mode: 0o600 });
  await copyIn(target, run, confPath, edited, scratch);
  const written = await copyOut(target, run, confPath, scratch);
  if (!written || sha256(written) !== journal.editedSha256) {
    const restored = await restoreLegacyAutostart({ target, run, stateDir });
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
  stateDir: string;
}): Promise<{ ok: boolean; detail: string }> {
  const { target, run, stateDir } = input;
  const journal = await readLegacyAutostartJournal(stateDir);
  if (!journal || journal.containerId !== target.containerId) return { ok: true, detail: "" };
  const failed = (why: string) => ({
    ok: false,
    detail: `The Dev container's supervisor config could not be restored (${why}): its legacy Dev service will not start by itself until this is repaired.`,
  });
  let original: Buffer;
  try {
    original = await readFile(originalPath(stateDir));
  } catch {
    return failed("the saved original is missing");
  }
  if (sha256(original) !== journal.originalSha256) return failed("the saved original changed");
  const scratch = path.join(workDir(stateDir), "supervisord.conf.scratch");
  try {
    await copyIn(target, run, journal.confPath, original, scratch);
  } catch {
    return failed("Docker did not accept the copy");
  }
  const written = await copyOut(target, run, journal.confPath, scratch);
  if (!written || sha256(written) !== journal.originalSha256)
    return failed("the copy could not be verified");
  await clearLegacyAutostartJournal(stateDir);
  return { ok: true, detail: "" };
}

/** After a completed conversion the edit is permanent: forget the original. */
export async function clearLegacyAutostartJournal(stateDir: string): Promise<void> {
  await rm(journalPath(stateDir), { force: true });
  await rm(originalPath(stateDir), { force: true });
}
