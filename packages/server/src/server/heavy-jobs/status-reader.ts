import { execFile } from "node:child_process";
import { promisify } from "node:util";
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
 * ask the queue. The folder is the one scripts/heavy-job.mjs uses
 * (`VORTEO_HEAVY_QUEUE_DIR`, else `~/.local/share/vorteo-host/state/heavy-jobs`).
 */
export const HEAVY_JOB_STATUS_MAX_BYTES = 1024 * 1024;
const MAX_JOBS = 200;
const FACTORY_RECOVERY_MARKER = ".factory-heavy-run";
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
  liveGroups?: (ids: readonly number[]) => Promise<ReadonlySet<number>>;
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

const run = promisify(execFile);

async function findLiveGroups(ids: readonly number[]): Promise<ReadonlySet<number>> {
  if (process.platform === "win32") return new Set(ids.filter(processAlive));

  // A POSIX signal check also sees zombie-only groups, which no longer hold the slot.
  const { stdout } = await run("ps", ["-axo", "pgid=,stat="], { encoding: "utf8", timeout: 1_000 });
  const sought = new Set(ids);
  const live = new Set<number>();
  for (const line of stdout.split("\n")) {
    const [id, state] = line.trim().split(/\s+/);
    const groupId = Number(id);
    if (state && !state.startsWith("Z") && sought.has(groupId)) live.add(groupId);
  }
  return live;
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
async function readPlainFile(file: string, maxBytes: number): Promise<string | null> {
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
    const buffer = Buffer.alloc(Math.min(stat.size, maxBytes) + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > maxBytes) throw new RefusedFile("it is too large");
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** The queue replaces its file atomically; a read that lands on a replacement looks once more. */
async function readSteadyFile(file: string, maxBytes: number): Promise<string | null> {
  try {
    return await readPlainFile(file, maxBytes);
  } catch (error) {
    if (error instanceof ReplacedFile) return readPlainFile(file, maxBytes);
    throw error;
  }
}

/** Every time in the document is a date a clock can show, and none is in the future. */
function timesInRange(status: HeavyJobStatus, now: number): boolean {
  const latest = now + FUTURE_SLACK_MS;
  const valid = (time: number | null | undefined) =>
    time === null || time === undefined || (Number.isFinite(time) && time >= 0 && time <= latest);
  return (
    valid(status.observedAt) &&
    status.jobs.every((job) => valid(job.arrivedAt) && valid(job.startedAt))
  );
}

const clip = (value: string) =>
  value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value;

function trimmed(
  status: HeavyJobStatus,
  isAlive: (pid: number) => boolean,
  liveGroups: ReadonlySet<number>,
  hasFactoryMarker: boolean,
): HeavyJobStatus {
  // A job whose process has ended is gone, even when the queue has not rewritten the file yet.
  const jobs = status.jobs
    .filter((job) => {
      if (job.id === FACTORY_RECOVERY_MARKER) return hasFactoryMarker;
      if (job.processGroupId) return liveGroups.has(job.processGroupId);
      return typeof job.pid !== "number" || isAlive(job.pid);
    })
    .slice(0, MAX_JOBS);
  // The parsed document is this call's own copy, so it is trimmed in place.
  for (const job of jobs) {
    job.label = clip(job.label);
    if (job.wait?.text) job.wait.text = clip(job.wait.text);
  }
  status.jobs = jobs;
  return status;
}

export async function readHeavyJobStatus({
  env = process.env,
  homedir = os.homedir(),
  isAlive = processAlive,
  liveGroups = findLiveGroups,
  now = Date.now(),
  bootedAt = now - os.uptime() * 1000,
}: ReadHeavyJobStatusOptions): Promise<HeavyJobStatusRead> {
  const queueDir = defaultHeavyJobQueueDir(env, homedir);
  const file = path.join(queueDir, HEAVY_JOB_STATUS_FILE_NAME);
  const refused = (reason: string): HeavyJobStatusRead => ({
    status: null,
    source: "file",
    error: `The heavy-job status file was not read: ${reason}.`,
  });
  let text: string | null;
  try {
    text = await readSteadyFile(file, HEAVY_JOB_STATUS_MAX_BYTES);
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
  const groupIds = result.data.jobs.flatMap((job) =>
    job.processGroupId ? [job.processGroupId] : [],
  );
  let groups: ReadonlySet<number> = new Set();
  if (groupIds.length) {
    try {
      groups = await liveGroups(groupIds);
    } catch {
      return refused("its process groups could not be checked");
    }
  }
  let hasFactoryMarker = false;
  if (result.data.jobs.some((job) => job.id === FACTORY_RECOVERY_MARKER)) {
    // A marker retains the slot after its old owner and guard stop. An older snapshot can
    // still list the recovery row after another writer clears the marker.
    try {
      await fs.lstat(path.join(queueDir, FACTORY_RECOVERY_MARKER));
      hasFactoryMarker = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        return refused("its Factory recovery marker could not be checked");
      }
    }
  }
  return {
    status: trimmed(result.data, isAlive, groups, hasFactoryMarker),
    source: "file",
    error: null,
  };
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
  options: Omit<ReadHeavyJobStatusOptions, "now"> & {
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
    ...readOptions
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
        pending = read({ ...readOptions, now: pendingSince }).then(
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
