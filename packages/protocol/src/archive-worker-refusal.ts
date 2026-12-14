/**
 * Why Clear finished's guarded archive left a worker alone. The daemon sends it on the existing
 * optional `rpc_error.code` as `archive_worker_<reason>`; only clients that send
 * `ifFinishedWorkerOf` receive it.
 */
export type ArchiveWorkerRefusal =
  | "not_finished"
  | "needs_you"
  | "working"
  | "failed"
  | "waiting"
  | "subagents"
  | "moved"
  | "gone";

export const ARCHIVE_WORKER_REFUSAL_CODE_PREFIX = "archive_worker_";

const REFUSALS: readonly ArchiveWorkerRefusal[] = [
  "not_finished",
  "needs_you",
  "working",
  "failed",
  "waiting",
  "subagents",
  "moved",
  "gone",
];

export function archiveWorkerRefusalCode(refusal: ArchiveWorkerRefusal): string {
  return `${ARCHIVE_WORKER_REFUSAL_CODE_PREFIX}${refusal}`;
}

/**
 * Reads a refusal from an `rpc_error.code`. An unknown `archive_worker_*` code from a newer daemon
 * reads as `not_finished`; any other code is not a refusal.
 */
export function parseArchiveWorkerRefusal(code: string | undefined): ArchiveWorkerRefusal | null {
  if (!code?.startsWith(ARCHIVE_WORKER_REFUSAL_CODE_PREFIX)) return null;
  const refusal = code.slice(ARCHIVE_WORKER_REFUSAL_CODE_PREFIX.length);
  return REFUSALS.find((candidate) => candidate === refusal) ?? "not_finished";
}
