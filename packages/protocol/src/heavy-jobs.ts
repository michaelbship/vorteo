import { z } from "zod";

/**
 * "Heavy-job status v1": what a machine's heavy-job queue is doing, shown in the app's Build queue
 * card. The queue keeps this document current in a file in its own queue folder, and the daemon
 * only reads that file; it never runs anything to ask the queue. `scripts/heavy-job.mjs` writes
 * it with `kind: "slot"` (one job at a time); a queue that admits several jobs against a
 * processor budget writes `kind: "budget"`. A queue may write more fields than these; the daemon
 * passes on only what the card uses.
 *
 * Codes (`kind`, `state`, `reason`) are plain strings so a queue can add codes without
 * breaking older apps. Clients treat an unknown job state as waiting and an unknown reason as
 * unexplained.
 */
export const HEAVY_JOB_STATUS_FILE_NAME = "heavy-job-status.v1";

export const HeavyJobWaitSchema = z.object({
  /** For example `slot`, `memory`, `processor`, `queue`, `outside`, `quiet`, `measuring`. */
  reason: z.string(),
  /** The queue's own sentence for why the job waits. */
  text: z.string().nullable().optional(),
  /** The id of the job this one waits behind, when the queue knows it. */
  behind: z.string().nullable().optional(),
});

export const HeavyJobSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** `running` or `waiting`. */
  state: z.string(),
  arrivedAt: z.number().nullable().optional(),
  startedAt: z.number().nullable().optional(),
  /** Cores granted to a running job, or needed by a waiting one, when the queue counts cores. */
  cores: z.number().nullable().optional(),
  /** The job's own process. The daemon drops jobs whose process has ended. */
  pid: z.number().nullable().optional(),
  /** A foreground job may retain the slot through its process group after its wrapper exits. */
  processGroupId: z.number().int().positive().max(2_147_483_647).optional(),
  /** The thread that started the job (`PASEO_AGENT_ID` in its shell), when known. */
  agentId: z.string().nullable().optional(),
  /** Why a waiting job waits; null when it starts at the queue's next look. */
  wait: HeavyJobWaitSchema.nullable().optional(),
  /** How long jobs like this one usually run, from the queue's history. */
  typicalSeconds: z.number().nullable().optional(),
});

export const HeavyJobStatusSchema = z.object({
  version: z.number(),
  /** Opaque identity shared by daemons reading the same queue directory. */
  queueId: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  /** `slot` or `budget`. */
  kind: z.string(),
  /** When the queue wrote this document, in milliseconds since the epoch. */
  observedAt: z.number(),
  /** Budget queues: the processor budget all heavy work shares. */
  budget: z
    .object({
      cores: z.number(),
      targetPercent: z.number(),
      usedPercent: z.number().nullable().optional(),
      roomCores: z.number().nullable().optional(),
      measuredAt: z.number().nullable().optional(),
    })
    .nullable()
    .optional(),
  /** A hold on all new work, such as the quiet period after a restart. */
  hold: z
    .object({
      reason: z.string(),
      text: z.string().nullable().optional(),
      until: z.number().nullable().optional(),
    })
    .nullable()
    .optional(),
  /** Running jobs first, in start order, then waiting jobs in line order. */
  jobs: z.array(HeavyJobSchema),
});

export type HeavyJobWait = z.infer<typeof HeavyJobWaitSchema>;
export type HeavyJob = z.infer<typeof HeavyJobSchema>;
export type HeavyJobStatus = z.infer<typeof HeavyJobStatusSchema>;

export const HeavyJobsGetStatusRequestSchema = z.object({
  type: z.literal("heavy_jobs.get_status.request"),
  requestId: z.string(),
});

export const HeavyJobsGetStatusResponseSchema = z.object({
  type: z.literal("heavy_jobs.get_status.response"),
  payload: z.object({
    requestId: z.string(),
    /** Null when this environment has no heavy-job status file, or it could not be read. */
    status: HeavyJobStatusSchema.nullable(),
    /** `file` when a status file was read, `none` when this environment has none. */
    source: z.string(),
    error: z.string().nullable(),
    /** The host's clock when it answered, so a client can measure ages by the host's time. */
    readAt: z.number().optional(),
  }),
});
