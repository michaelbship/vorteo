import { constants, promises as fs, type Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HEAVY_JOB_STATUS_FILE_NAME,
  HeavyJobStatusSchema,
  type HeavyJobStatus,
} from "@getpaseo/protocol/heavy-jobs";

/**
 * Reads what this environment's heavy-job queue is doing. The queue keeps a "heavy-job status v1"
 * document current in its own folder; the daemon only reads that file and never runs anything to
 * ask the queue. By default the folder is the one scripts/heavy-job.mjs uses
 * (`VORTEO_HEAVY_QUEUE_DIR`, else `~/.local/share/vorteo-host/state/heavy-jobs`). A machine whose
 * heavy work goes through another queue writing the same document can name that file in a private
 * `heavy-jobs.json` in the daemon's home: `{ "statusFile": "/absolute/path" }`.
 */
export const HEAVY_JOB_SETTINGS_FILE_NAME = "heavy-jobs.json";
export const HEAVY_JOB_STATUS_MAX_BYTES = 1024 * 1024;
const MAX_JOBS = 200;
const MAX_TEXT = 300;
/** How far ahead of this computer's clock a time in the file may be, for a clock change. */
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

export interface HeavyJobStatusRead {
  status: HeavyJobStatus | null;
  /** `file` when a status file exists, `none` when this environment has none. */
  source: "file" | "none";
  error: string | null;
}

export interface ReadHeavyJobStatusOptions {
  paseoHome: string;
  env?: NodeJS.ProcessEnv;
  homedir?: string;
  /** Whether a job's process still exists. */
  isAlive?: (pid: number) => boolean;
  /** When this computer last started; a file written before then describes processes now gone. */
  bootedAt?: number;
  /** This computer's clock now. */
  now?: number;
}

const NONE: HeavyJobStatusRead = { status: null, source: "none", error: null };

class RefusedFile extends Error {}

/** The file was replaced between the look and the open, as the queue does on every write. */
class ReplacedFile extends RefusedFile {}

export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function defaultHeavyJobQueueDir(env: NodeJS.ProcessEnv, homedir: string): string {
  return (
    env.VORTEO_HEAVY_QUEUE_DIR ||
    path.join(homedir, ".local", "share", "vorteo-host", "state", "heavy-jobs")
  );
}

/**
 * Reads a regular file without following a symlink, up to `maxBytes`. Returns null when it does
 * not exist. Throws `RefusedFile` for anything else that is not a plain file of an acceptable size.
 */
async function readPlainFile(
  file: string,
  maxBytes: number,
  check?: (stat: Stats) => void,
): Promise<string | null> {
  // Look before opening: opening a FIFO or a device can block or have side effects.
  let seen: Stats;
  try {
    seen = await fs.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new RefusedFile("it cannot be read");
  }
  if (seen.isSymbolicLink()) throw new RefusedFile("it is a symbolic link");
  if (!seen.isFile()) throw new RefusedFile("it is not a regular file");
  let handle: fs.FileHandle;
  try {
    // O_NOFOLLOW refuses a symlink swapped in since the look, so the file cannot lead elsewhere.
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP" || code === "EMLINK") throw new RefusedFile("it is a symbolic link");
    throw new RefusedFile("it cannot be opened");
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new RefusedFile("it is not a regular file");
    if (stat.ino !== seen.ino || stat.dev !== seen.dev)
      throw new ReplacedFile("it changed while read");
    if (stat.size > maxBytes) throw new RefusedFile("it is too large");
    check?.(stat);
    const buffer = Buffer.alloc(Math.min(stat.size, maxBytes) + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > maxBytes) throw new RefusedFile("it is too large");
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** The queue replaces its file atomically; a read that lands on a replacement looks once more. */
async function readSteadyFile(
  file: string,
  maxBytes: number,
  check?: (stat: Stats) => void,
): Promise<string | null> {
  try {
    return await readPlainFile(file, maxBytes, check);
  } catch (error) {
    if (error instanceof ReplacedFile) return readPlainFile(file, maxBytes, check);
    throw error;
  }
}

/** Only the daemon's own user may write a file that decides what it reads or shows. */
function ownerOnly(stat: Stats): void {
  const uid = process.getuid?.();
  if ((uid !== undefined && stat.uid !== uid) || stat.mode & 0o022) {
    throw new RefusedFile("others can change it");
  }
}

/** Every time in the document is a date a clock can show, and none is in the future. */
function timesInRange(status: HeavyJobStatus, now: number): boolean {
  const latest = now + FUTURE_SLACK_MS;
  const valid = (time: number | null | undefined) =>
    time === null || time === undefined || (Number.isFinite(time) && time >= 0 && time <= latest);
  // A hold may last into the future, but only to a date a clock can show.
  const until = status.hold?.until;
  return (
    valid(status.observedAt) &&
    valid(status.budget?.measuredAt) &&
    (until === null || until === undefined || Number.isFinite(new Date(until).getTime())) &&
    status.jobs.every((job) => valid(job.arrivedAt) && valid(job.startedAt))
  );
}

/** The status file named by the private settings file, or null when there is none. */
async function configuredStatusFile(paseoHome: string): Promise<string | null> {
  const text = await readPlainFile(
    path.join(paseoHome, HEAVY_JOB_SETTINGS_FILE_NAME),
    64 * 1024,
    ownerOnly,
  );
  if (text === null) return null;
  let statusFile: unknown;
  try {
    statusFile = (JSON.parse(text) as { statusFile?: unknown } | null)?.statusFile;
  } catch {
    throw new RefusedFile("it is not valid JSON");
  }
  if (typeof statusFile !== "string" || !path.isAbsolute(statusFile)) {
    throw new RefusedFile("it does not name an absolute statusFile path");
  }
  return statusFile;
}

const clip = (value: string) =>
  value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value;

function trimmed(status: HeavyJobStatus, isAlive: (pid: number) => boolean): HeavyJobStatus {
  // A job whose process has ended is gone, even when the queue has not rewritten the file yet.
  const jobs = status.jobs
    .filter((job) => typeof job.pid !== "number" || isAlive(job.pid))
    .slice(0, MAX_JOBS);
  // The parsed document is this call's own copy, so it is trimmed in place.
  for (const job of jobs) {
    job.label = clip(job.label);
    if (job.wait?.text) job.wait.text = clip(job.wait.text);
  }
  if (status.hold?.text) status.hold.text = clip(status.hold.text);
  status.jobs = jobs;
  return status;
}

export async function readHeavyJobStatus({
  paseoHome,
  env = process.env,
  homedir = os.homedir(),
  isAlive = processAlive,
  now = Date.now(),
  bootedAt = now - os.uptime() * 1000,
}: ReadHeavyJobStatusOptions): Promise<HeavyJobStatusRead> {
  let configured: string | null;
  try {
    configured = await configuredStatusFile(paseoHome);
  } catch (error) {
    // Reported as a refused file, so the card shows why instead of hiding.
    const reason = error instanceof RefusedFile ? error.message : "it cannot be read";
    return {
      status: null,
      source: "file",
      error: `The heavy-job settings file was not used: ${reason}.`,
    };
  }
  const file =
    configured ?? path.join(defaultHeavyJobQueueDir(env, homedir), HEAVY_JOB_STATUS_FILE_NAME);
  const refused = (reason: string): HeavyJobStatusRead => ({
    status: null,
    source: "file",
    error: `The heavy-job status file was not read: ${reason}.`,
  });
  let text: string | null;
  try {
    // A file named in the settings may sit anywhere, so it must be the owner's alone too.
    text = await readSteadyFile(
      file,
      HEAVY_JOB_STATUS_MAX_BYTES,
      configured ? ownerOnly : undefined,
    );
  } catch (error) {
    return refused(error instanceof RefusedFile ? error.message : "it cannot be read");
  }
  if (text === null) return NONE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return refused("it is not valid JSON");
  }
  const result = HeavyJobStatusSchema.safeParse(parsed);
  if (!result.success) return refused("it is not a heavy-job status document");
  if (result.data.version !== 1) return refused(`it uses format version ${result.data.version}`);
  // A time no clock can show, or one in the future, would defeat the boot check below.
  if (!timesInRange(result.data, now)) return refused("it has a time that is out of range");
  // Its process ids may now belong to unrelated processes, so nothing in it is current.
  if (result.data.observedAt < bootedAt) return NONE;
  return { status: trimmed(result.data, isAlive), source: "file", error: null };
}

const TIMED_OUT: HeavyJobStatusRead = {
  status: null,
  source: "file",
  error: "The heavy-job status file did not answer in time.",
};

/**
 * Shares reads: an answer is reused for `maxAgeMs`, and while a read is pending no other starts,
 * so a status file on a hung disk ties up at most one file-system thread. A read that takes longer
 * than `timeoutMs` is answered with an error; it keeps its thread until the disk lets go, and
 * until then every request is answered with that error at once.
 */
export function createHeavyJobStatusReader(
  options: ReadHeavyJobStatusOptions & {
    maxAgeMs?: number;
    timeoutMs?: number;
    now?: () => number;
    read?: (options: ReadHeavyJobStatusOptions) => Promise<HeavyJobStatusRead>;
  },
) {
  const {
    maxAgeMs = 2_000,
    timeoutMs = 5_000,
    now = Date.now,
    read = readHeavyJobStatus,
  } = options;
  let answered: { at: number; result: HeavyJobStatusRead } | null = null;
  let pending: Promise<HeavyJobStatusRead> | null = null;
  let pendingSince = 0;
  return {
    read(): Promise<HeavyJobStatusRead> {
      if (answered && now() - answered.at < maxAgeMs) return Promise.resolve(answered.result);
      // A read already past its limit is stuck; waiting on it again would only add delay.
      if (pending && now() - pendingSince >= timeoutMs) return Promise.resolve(TIMED_OUT);
      if (!pending) {
        pendingSince = now();
        pending = read(options).then(
          (result) => {
            answered = { at: now(), result };
            pending = null;
            return result;
          },
          () => {
            pending = null;
            return {
              status: null,
              source: "file",
              error: "The heavy-job status file cannot be read.",
            };
          },
        );
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<HeavyJobStatusRead>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
      });
      return Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
    },
  };
}

const readers = new Map<string, ReturnType<typeof createHeavyJobStatusReader>>();

/** The daemon's one reader for a home, shared by every connection. */
export function sharedHeavyJobStatusReader(paseoHome: string) {
  let reader = readers.get(paseoHome);
  if (!reader) {
    reader = createHeavyJobStatusReader({ paseoHome });
    readers.set(paseoHome, reader);
  }
  return reader;
}
