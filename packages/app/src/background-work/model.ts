import type { AgentBackgroundWorkItem } from "@getpaseo/protocol/agent-background-work";
import { foldsEndedRows, orderCardRows, type CardRowOrder } from "@/card-list/order";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";

/** What the app knows how to name. A newer daemon's kind or status falls back to `other`. */
export type BackgroundWorkKind = "command" | "monitor" | "other";
export type BackgroundWorkStatus =
  | "running"
  | "completed"
  | "failed"
  | "stopped"
  | "lost"
  | "other";

const KINDS = new Set(["command", "monitor"]);
const STATUSES = new Set(["running", "completed", "failed", "stopped", "lost"]);

export function backgroundWorkKind(item: AgentBackgroundWorkItem): BackgroundWorkKind {
  return KINDS.has(item.kind) ? (item.kind as BackgroundWorkKind) : "other";
}

export function backgroundWorkStatus(item: AgentBackgroundWorkItem): BackgroundWorkStatus {
  return STATUSES.has(item.status) ? (item.status as BackgroundWorkStatus) : "other";
}

/**
 * The status mark, in the vocabulary every other status icon in the app uses: the turning ring
 * for work in flight, the failed mark for work that did not finish, and the idle mark for work
 * that finished. Lost work was cut off when the thread's runtime closed; it asks nothing of the
 * owner, so it takes the failed mark, not the needs-input alert. Finished work asks nothing
 * either, so it takes the idle mark, as a finished sub-agent does, not ready-to-review. A
 * stopped row carries no mark, because nothing is wrong and nothing is moving.
 */
export function backgroundWorkStatusBucket(
  status: BackgroundWorkStatus,
): SidebarStateBucket | null {
  switch (status) {
    case "running":
      return "running";
    case "failed":
    case "lost":
      return "failed";
    case "completed":
      return "done";
    default:
      return null;
  }
}

/** Background work in the three groups every card list uses, each newest first. */
export interface GroupedBackgroundWork {
  /** Work that failed or was lost: the agent was told, but the owner may want to know. */
  needsYou: AgentBackgroundWorkItem[];
  running: AgentBackgroundWorkItem[];
  /** Work that finished, stopped, or is in a state this app does not know. */
  ended: AgentBackgroundWorkItem[];
}

const GROUP_BUCKETS = {
  needsYou: "failed",
  running: "running",
  ended: "done",
} as const satisfies Record<keyof GroupedBackgroundWork, SidebarStateBucket>;

function backgroundWorkGroup(item: AgentBackgroundWorkItem): keyof GroupedBackgroundWork {
  const bucket = backgroundWorkStatusBucket(backgroundWorkStatus(item));
  if (bucket === "failed") return "needsYou";
  return bucket === "running" ? "running" : "ended";
}

/**
 * A running row entered its state when it started; any other row when it ended. Every ended row
 * ranks as done, marked or not, so a stopped row and a finished one sort by time alone.
 */
function backgroundWorkRowOrder(item: AgentBackgroundWorkItem): CardRowOrder {
  const group = backgroundWorkGroup(item);
  const at = group === "running" ? item.startedAt : (item.endedAt ?? item.startedAt);
  return { bucket: GROUP_BUCKETS[group], enteredAt: new Date(at) };
}

/** The group a row sorts into, in the shared status words, for the tint when it moves. */
export function backgroundWorkBand(item: AgentBackgroundWorkItem): SidebarStateBucket {
  return GROUP_BUCKETS[backgroundWorkGroup(item)];
}

/**
 * The shared card list order: what did not finish first, then what is running, then what ended,
 * newest first inside each group by when the row entered its state, so a long-running command
 * that has just failed comes to the top and a row moves only when its state changes.
 */
export function groupBackgroundWork(
  items: readonly AgentBackgroundWorkItem[],
): GroupedBackgroundWork {
  const groups: GroupedBackgroundWork = { needsYou: [], running: [], ended: [] };
  for (const item of items) groups[backgroundWorkGroup(item)].push(item);
  return {
    needsYou: orderCardRows(groups.needsYou, backgroundWorkRowOrder),
    running: orderCardRows(groups.running, backgroundWorkRowOrder),
    ended: orderCardRows(groups.ended, backgroundWorkRowOrder),
  };
}

export function foldsEndedBackgroundWork(groups: GroupedBackgroundWork): boolean {
  return foldsEndedRows(groups.needsYou.length + groups.running.length, groups.ended.length);
}

export function countRunningBackgroundWork(items: readonly AgentBackgroundWorkItem[]): number {
  return items.filter((item) => item.status === "running").length;
}
