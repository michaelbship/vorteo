import type { HeavyJob, HeavyJobStatus } from "@getpaseo/protocol/heavy-jobs";
import {
  IDENTITY_COLOR_NAMES,
  deriveIdentityColorName,
  identityColor,
} from "@/styles/identity-colors";

/** A busy line written longer ago than this is shown with its time instead of as current. */
export const STALE_AFTER_MS = 30_000;

export interface BuildQueueEnvironmentInput {
  serverId: string;
  /** What the owner calls this computer, such as "Host" or "Dev". */
  label: string;
  /** Null when the environment has no heavy-job status file or the host cannot report one. */
  status: HeavyJobStatus | null;
  /** Why the host refused its status file; the environment shows it instead of a line. */
  error?: string | null;
  /** The last read failed, so whatever is shown is from an earlier read. */
  fetchFailed?: boolean;
  /** The host's own clock now, when known; ages and the timeline use it over the device's. */
  hostNow?: number;
  /** The host's clock when it answered the read whose status is shown. */
  readAt?: number;
}

export interface BuildQueueOptions {
  now: number;
  /** The thread whose cards show the queue; its own jobs are marked. */
  viewerServerId: string;
  viewerAgentId: string | null;
  threadOwner: (agentId: string) => BuildQueueThreadOwner | null;
}

/**
 * Why a job waits, in the owner's terms:
 * - `room`: first in line, waiting for enough processor room under the target.
 * - `outside`: first in line, waiting for other apps to use less of the processor.
 * - `slot`: first in line of a one-at-a-time queue, waiting for the running job.
 * - `behind`: waiting for the first in line to start.
 * - `line`: there is room, but starting now could delay the first in line.
 * - `memory`, `restart`, `measuring`: a hold on all new work.
 * - `starting`: starts at the queue's next look.
 */
export type BuildQueueWaitKind =
  | "room"
  | "outside"
  | "slot"
  | "behind"
  | "line"
  | "memory"
  | "restart"
  | "measuring"
  | "starting"
  | "unknown";

export interface BuildQueueThreadOwner {
  serverId: string;
  title: string | null;
}

interface BuildQueueThreadDirectory {
  serverIds: readonly string[];
  read: (serverId: string, agentId: string) => { title?: string | null } | null | undefined;
}

export function findBuildQueueThreadOwner(
  agentId: string,
  directory: BuildQueueThreadDirectory,
): BuildQueueThreadOwner | null {
  let owner: BuildQueueThreadOwner | null = null;
  for (const serverId of directory.serverIds) {
    const thread = directory.read(serverId, agentId);
    if (!thread) continue;
    if (owner) return null;
    owner = { serverId, title: thread.title?.trim() || null };
  }
  return owner;
}

export interface BuildQueueThread extends BuildQueueThreadOwner {
  agentId: string;
  /** Index into the ten identity colours; unique among the threads in view while there are ten or fewer. */
  colorIndex: number;
}

export interface BuildQueueWait {
  kind: BuildQueueWaitKind;
  /** The job this one waits behind: the first in line, or the running job for a slot queue. */
  behindId: string | null;
  needCores: number | null;
}

export interface BuildQueueRow {
  id: string;
  label: string;
  state: "running" | "waiting";
  /** Place in the waiting line, from 1; null for running jobs. */
  position: number | null;
  cores: number | null;
  arrivedAt: number | null;
  startedAt: number | null;
  typicalSeconds: number | null;
  thread: BuildQueueThread | null;
  hasThread: boolean;
  mine: boolean;
  wait: BuildQueueWait | null;
}

export interface BuildQueueCapacity {
  cores: number;
  targetPercent: number;
  usedPercent: number | null;
  roomCores: number | null;
  measuredAt: number | null;
  /** Cores granted to each running job, in the running order. */
  segments: { jobId: string; cores: number; colorIndex: number | null }[];
  /** Measured use beyond what running jobs were granted: other apps and agents. */
  otherCores: number;
}

export interface BuildQueueEnvironment {
  serverId: string;
  label: string;
  kind: string;
  /** When what is shown was last known to be true, while it may be out of date; null otherwise. */
  asOf: number | null;
  /** "Now" by this computer's clock. */
  now: number;
  /**
   * What is shown may be out of date: the last read failed, or a budget queue, which rewrites its
   * file every few seconds while busy, has not done so recently.
   */
  stale: boolean;
  /** Why the computer's status file was refused, shown in place of its line. */
  error: string | null;
  capacity: BuildQueueCapacity | null;
  hold: { kind: BuildQueueWaitKind; text: string | null; until: number | null } | null;
  running: BuildQueueRow[];
  waiting: BuildQueueRow[];
  /** Threads with at least one waiting job: the work this line is holding up. */
  heldThreads: number;
}

export interface BuildQueueView {
  environments: BuildQueueEnvironment[];
  runningCount: number;
  waitingCount: number;
  /** Something runs, waits or was refused somewhere; otherwise the card stays hidden. */
  visible: boolean;
}

/** A time a clock can show; anything else is never formatted. */
function showableTime(time: number | undefined): number | null {
  return time !== undefined && Number.isFinite(new Date(time).getTime()) ? time : null;
}

const HOLD_KINDS: Record<string, BuildQueueWaitKind> = {
  memory: "memory",
  quiet: "restart",
  measuring: "measuring",
};

/** When what is shown was last known to be true, while it may be out of date. */
function asOfTime(
  input: BuildQueueEnvironmentInput,
  observedAt: number,
  fileStale: boolean,
): number | null {
  // A budget queue rewrites its file every few seconds, so an old file dates itself.
  if (fileStale) return showableTime(observedAt);
  // The last good read saw this; a queue that writes only on changes was right until then.
  if (input.fetchFailed) return showableTime(input.readAt ?? observedAt);
  return null;
}

function waitKind(reason: string | undefined, first: boolean): BuildQueueWaitKind {
  if (reason === undefined || reason === "starting") return first ? "starting" : "behind";
  if (HOLD_KINDS[reason]) return HOLD_KINDS[reason];
  switch (reason) {
    case "processor":
      return first ? "room" : "behind";
    case "outside":
      return first ? "outside" : "behind";
    case "slot":
      return first ? "slot" : "behind";
    case "queue":
      return "line";
    default:
      return "unknown";
  }
}

/** Identity colours whose hues are closer than this read as one colour side by side. */
const NEAR_HUE_DEGREES = 30;

/** The hue of a "#rrggbb" colour, in degrees. */
function hueOf(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  if (range === 0) return 0;
  let sector = (r - g) / range + 4;
  if (max === r) sector = ((g - b) / range + 6) % 6;
  else if (max === g) sector = (b - r) / range + 2;
  return sector * 60;
}

const HUES = IDENTITY_COLOR_NAMES.map((name) => hueOf(identityColor(name)));

function nearHues(a: number, b: number): boolean {
  const apart = Math.abs(HUES[a] - HUES[b]) % 360;
  return Math.min(apart, 360 - apart) < NEAR_HUE_DEGREES;
}

/**
 * Threads in order of their earliest job; each takes its own identity colour or the next free
 * one, skipping a colour of nearly the same hue as one already in view while another is free.
 */
function assignThreadColors(inputs: readonly BuildQueueEnvironmentInput[]): Map<string, number> {
  const earliest = new Map<string, number>();
  for (const { status } of inputs) {
    for (const job of status?.jobs ?? []) {
      if (!job.agentId) continue;
      const when = job.arrivedAt ?? job.startedAt ?? Number.MAX_SAFE_INTEGER;
      earliest.set(job.agentId, Math.min(earliest.get(job.agentId) ?? when, when));
    }
  }
  const ordered = [...earliest.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
  const colors = new Map<string, number>();
  const taken = new Set<number>();
  const count = IDENTITY_COLOR_NAMES.length;
  for (const [agentId] of ordered) {
    const own = IDENTITY_COLOR_NAMES.indexOf(deriveIdentityColorName(agentId));
    const order = Array.from({ length: count }, (_, step) => (own + step) % count);
    const apart = (candidate: number) => [...taken].every((used) => !nearHues(candidate, used));
    const index =
      order.find((candidate) => !taken.has(candidate) && apart(candidate)) ??
      order.find((candidate) => !taken.has(candidate)) ??
      own;
    taken.add(index);
    colors.set(agentId, index);
  }
  return colors;
}

function deriveEnvironment(
  input: BuildQueueEnvironmentInput & { status: HeavyJobStatus },
  colors: Map<string, number>,
  options: BuildQueueOptions,
): BuildQueueEnvironment {
  const { status } = input;
  function row(
    job: HeavyJob,
    state: BuildQueueRow["state"],
    position: number | null,
  ): BuildQueueRow {
    const agentId = job.agentId;
    const owner = agentId ? options.threadOwner(agentId) : null;
    const thread =
      agentId && owner ? { ...owner, agentId, colorIndex: colors.get(agentId) ?? 0 } : null;
    const mine = thread?.serverId === options.viewerServerId && agentId === options.viewerAgentId;
    return {
      id: job.id,
      label: job.label,
      state,
      position,
      cores: job.cores ?? null,
      arrivedAt: job.arrivedAt ?? null,
      startedAt: job.startedAt ?? null,
      typicalSeconds: job.typicalSeconds ?? null,
      thread,
      hasThread: Boolean(agentId),
      mine,
      wait: null,
    };
  }

  const runningJobs = status.jobs.filter((job) => job.state === "running");
  // Anything not running waits, including states a newer queue may add.
  const waitingJobs = status.jobs.filter((job) => job.state !== "running");
  const running = runningJobs.map((job) => row(job, "running", null));
  const first = waitingJobs[0];
  const waiting = waitingJobs.map((job, index) => {
    const kind = waitKind(job.wait?.reason, index === 0);
    let behindId = job.wait?.behind ?? null;
    if (!behindId && index > 0) behindId = first.id;
    if (!behindId && kind === "slot") behindId = runningJobs[0]?.id ?? null;
    const waitingRow = row(job, "waiting", index + 1);
    waitingRow.wait = { kind, behindId, needCores: job.cores ?? null };
    return waitingRow;
  });

  let capacity: BuildQueueCapacity | null = null;
  // Without cores there is nothing to draw the bar against.
  if (status.budget && status.budget.cores > 0) {
    const { cores, targetPercent } = status.budget;
    const usedPercent = status.budget.usedPercent ?? null;
    const segments = runningJobs
      .filter((job) => (job.cores ?? 0) > 0)
      .map((job) => ({
        jobId: job.id,
        cores: job.cores ?? 0,
        colorIndex: job.agentId ? (colors.get(job.agentId) ?? null) : null,
      }));
    const granted = segments.reduce((sum, segment) => sum + segment.cores, 0);
    capacity = {
      cores,
      targetPercent,
      usedPercent,
      roomCores: status.budget.roomCores ?? null,
      measuredAt: status.budget.measuredAt ?? null,
      segments,
      otherCores: usedPercent === null ? 0 : Math.max(0, (usedPercent / 100) * cores - granted),
    };
  }

  const heldThreads = new Set(waitingJobs.flatMap((job) => (job.agentId ? [job.agentId] : [])))
    .size;
  const now = input.hostNow ?? options.now;
  // A budget queue rewrites its file every few seconds while busy, so an old one is out of date.
  // A one-at-a-time queue writes only when something changes, and the daemon drops ended jobs,
  // so its file's age alone means nothing. Either is out of date once a read has failed.
  const budgetStale =
    status.jobs.length > 0 && status.budget != null && now - status.observedAt > STALE_AFTER_MS;
  return {
    serverId: input.serverId,
    label: input.label,
    kind: status.kind,
    asOf: asOfTime(input, status.observedAt, budgetStale),
    now,
    stale: Boolean(input.fetchFailed) || budgetStale,
    error: null,
    capacity,
    hold: status.hold
      ? {
          kind: waitKind(status.hold.reason, true),
          text: status.hold.text ?? null,
          until: showableTime(status.hold.until ?? undefined),
        }
      : null,
    running,
    waiting,
    heldThreads,
  };
}

/** A computer whose status file was refused: no line, only the reason. */
function refusedEnvironment(
  input: BuildQueueEnvironmentInput & { error: string },
  options: BuildQueueOptions,
): BuildQueueEnvironment {
  return {
    serverId: input.serverId,
    label: input.label,
    kind: "",
    asOf: null,
    now: input.hostNow ?? options.now,
    stale: Boolean(input.fetchFailed),
    error: input.error,
    capacity: null,
    hold: null,
    running: [],
    waiting: [],
    heldThreads: 0,
  };
}

function deduplicateSnapshotJobs(jobs: readonly HeavyJob[]): HeavyJob[] {
  const byId = new Map<string, HeavyJob>();
  for (const job of jobs) {
    const previous = byId.get(job.id);
    if (!previous) {
      const initial: HeavyJob = { ...job };
      if (initial.state === "running") delete initial.wait;
      byId.set(job.id, initial);
      continue;
    }
    const preferIncoming = previous.state !== "running" && job.state === "running";
    const preferred = preferIncoming ? job : previous;
    const fallback = preferIncoming ? previous : job;
    const merged: HeavyJob = {
      ...preferred,
      startedAt: preferred.startedAt ?? fallback.startedAt,
      arrivedAt: preferred.arrivedAt ?? fallback.arrivedAt,
      cores: preferred.cores ?? fallback.cores,
      typicalSeconds: preferred.typicalSeconds ?? fallback.typicalSeconds,
      agentId: preferred.agentId ?? fallback.agentId,
      processGroupId: preferred.processGroupId ?? fallback.processGroupId,
    };
    if (merged.state === "running") {
      delete merged.wait;
    } else {
      merged.wait = preferred.wait ?? fallback.wait;
    }
    byId.set(job.id, merged);
  }
  return [...byId.values()];
}

/** What each environment's heavy-job queue runs, what waits, in what order, and why. */
export function deriveBuildQueueView(
  inputs: readonly BuildQueueEnvironmentInput[],
  options: BuildQueueOptions,
): BuildQueueView {
  // Multiple daemon connections may serve the same queue. Keep its newest snapshot once.
  const queues = new Map<string, BuildQueueEnvironmentInput>();
  for (const input of inputs) {
    const queueId = input.status?.queueId;
    const key = queueId ? `queue:${queueId}` : `environment:${input.serverId}`;
    const previous = queues.get(key);
    const observedAt = input.status?.observedAt ?? 0;
    const previousObservation = previous?.status?.observedAt ?? 0;
    if (
      !previous ||
      observedAt > previousObservation ||
      (observedAt === previousObservation && previous.fetchFailed && !input.fetchFailed)
    ) {
      queues.set(key, input);
    }
  }
  const uniqueInputs: BuildQueueEnvironmentInput[] = [];
  for (const input of queues.values()) {
    uniqueInputs.push(
      input.status
        ? {
            ...input,
            status: { ...input.status, jobs: deduplicateSnapshotJobs(input.status.jobs) },
          }
        : input,
    );
  }
  const colors = assignThreadColors(uniqueInputs);
  const environments = uniqueInputs.flatMap((input) => {
    if (input.status)
      return [deriveEnvironment({ ...input, status: input.status }, colors, options)];
    if (input.error) return [refusedEnvironment({ ...input, error: input.error }, options)];
    return [];
  });
  const runningCount = environments.reduce(
    (sum, environment) => sum + environment.running.length,
    0,
  );
  const waitingCount = environments.reduce(
    (sum, environment) => sum + environment.waiting.length,
    0,
  );
  return {
    environments,
    runningCount,
    waitingCount,
    visible:
      runningCount + waitingCount > 0 ||
      environments.some((environment) => environment.error !== null),
  };
}
