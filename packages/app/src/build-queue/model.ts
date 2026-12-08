import type { HeavyJob, HeavyJobStatus } from "@getpaseo/protocol/heavy-jobs";
import {
  IDENTITY_COLOR_NAMES,
  deriveIdentityColorName,
  type IdentityColorName,
} from "@/styles/identity-colors";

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
  /** The host's own clock now, when known; the timeline uses it over the device's. */
  hostNow?: number;
  /** The host's clock when it answered the read whose status is shown. */
  readAt?: number;
}

export interface BuildQueueOptions {
  now: number;
  /** The thread whose cards show the queue; its own jobs are marked. */
  viewerAgentId: string | null;
  threadTitle: (agentId: string, serverId: string) => string | null;
}

/**
 * Why a job waits, in the owner's terms:
 * - `slot`: first in line, waiting for the running job to finish.
 * - `starting`: first in line with the slot free; it starts at the queue's next look.
 * - `memory`: first in line, held back by the memory guard.
 * - `behind`: waiting for the first in line to start.
 */
export type BuildQueueWaitKind = "slot" | "starting" | "memory" | "behind" | "unknown";

export interface BuildQueueThread {
  agentId: string;
  title: string | null;
  /** Index into the ten identity colours; unique among the threads in view while there are ten or fewer. */
  colorIndex: number;
}

export interface BuildQueueWait {
  kind: BuildQueueWaitKind;
  /** The job this one waits behind: the first in line, or the running job. */
  behindId: string | null;
}

export interface BuildQueueRow {
  id: string;
  label: string;
  state: "running" | "waiting";
  /** Place in the waiting line, from 1; null for running jobs. */
  position: number | null;
  arrivedAt: number | null;
  startedAt: number | null;
  thread: BuildQueueThread | null;
  mine: boolean;
  wait: BuildQueueWait | null;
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
   * The last read failed, so what is shown may be out of date. A one-at-a-time queue writes only
   * when something changes and the daemon drops ended jobs, so its file's age alone means nothing.
   */
  stale: boolean;
  /** Why the computer's status file was refused, shown in place of its line. */
  error: string | null;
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

function waitKind(reason: string | undefined, first: boolean): BuildQueueWaitKind {
  if (!first) return "behind";
  switch (reason) {
    case undefined:
    case "starting":
      return "starting";
    case "slot":
      return "slot";
    case "memory":
      return "memory";
    default:
      return "unknown";
  }
}

/** Pairs of identity colours that read as one colour side by side. */
const COLOR_FAMILY: Record<IdentityColorName, number> = {
  violet: 0,
  indigo: 0,
  sky: 1,
  blue: 1,
  emerald: 2,
  teal: 2,
  orange: 3,
  amber: 3,
  pink: 4,
  red: 4,
};

/**
 * Threads in order of their earliest job; each takes its own identity colour or the next free
 * one, skipping a colour whose near twin is already in view while another family is free.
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
  const families = new Set<number>();
  const count = IDENTITY_COLOR_NAMES.length;
  const family = (index: number) => COLOR_FAMILY[IDENTITY_COLOR_NAMES[index]];
  for (const [agentId] of ordered) {
    const own = IDENTITY_COLOR_NAMES.indexOf(deriveIdentityColorName(agentId));
    const order = Array.from({ length: count }, (_, step) => (own + step) % count);
    const index =
      order.find((candidate) => !taken.has(candidate) && !families.has(family(candidate))) ??
      order.find((candidate) => !taken.has(candidate)) ??
      own;
    taken.add(index);
    families.add(family(index));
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
  const thread = (job: HeavyJob): BuildQueueThread | null =>
    job.agentId
      ? {
          agentId: job.agentId,
          title: options.threadTitle(job.agentId, input.serverId),
          colorIndex: colors.get(job.agentId) ?? 0,
        }
      : null;
  const row = (job: HeavyJob, state: BuildQueueRow["state"], position: number | null) => ({
    id: job.id,
    label: job.label,
    state,
    position,
    arrivedAt: job.arrivedAt ?? null,
    startedAt: job.startedAt ?? null,
    thread: thread(job),
    mine: Boolean(options.viewerAgentId && job.agentId === options.viewerAgentId),
    wait: null as BuildQueueWait | null,
  });

  const runningJobs = status.jobs.filter((job) => job.state === "running");
  // Anything not running waits, including states a newer queue may add.
  const waitingJobs = status.jobs.filter((job) => job.state !== "running");
  const running = runningJobs.map((job) => row(job, "running", null));
  const first = waitingJobs[0];
  const waiting = waitingJobs.map((job, index) => {
    const kind = waitKind(job.wait?.reason, index === 0);
    let behindId: string | null = null;
    if (index > 0) behindId = first.id;
    else if (kind === "slot") behindId = runningJobs[0]?.id ?? null;
    const waitingRow = row(job, "waiting", index + 1);
    waitingRow.wait = { kind, behindId };
    return waitingRow;
  });
  const heldThreads = new Set(
    waiting.flatMap((entry) => (entry.thread ? [entry.thread.agentId] : [])),
  ).size;
  return {
    serverId: input.serverId,
    label: input.label,
    kind: status.kind,
    // The last good read saw this; a queue that writes only on changes was right until then.
    asOf: input.fetchFailed ? showableTime(input.readAt ?? status.observedAt) : null,
    now: input.hostNow ?? options.now,
    stale: Boolean(input.fetchFailed),
    error: null,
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
    running: [],
    waiting: [],
    heldThreads: 0,
  };
}

/** What each environment's heavy-job queue runs, what waits, in what order, and why. */
export function deriveBuildQueueView(
  inputs: readonly BuildQueueEnvironmentInput[],
  options: BuildQueueOptions,
): BuildQueueView {
  const colors = assignThreadColors(inputs);
  const environments = inputs.flatMap((input) => {
    if (input.status) {
      return [deriveEnvironment({ ...input, status: input.status }, colors, options)];
    }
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
