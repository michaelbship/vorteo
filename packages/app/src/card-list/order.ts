import { STATUS_KEY_ORDER, type SidebarStatusKeyState } from "@/utils/sidebar-agent-state";

/** What one row needs for the shared order: its state, and when it entered that state. */
export interface CardRowOrder {
  bucket: SidebarStatusKeyState | null;
  enteredAt: Date | null;
}

function rank(bucket: SidebarStatusKeyState | null): number {
  const index = bucket ? STATUS_KEY_ORDER.indexOf(bucket) : -1;
  return index === -1 ? STATUS_KEY_ORDER.length : index;
}

function isOldestFirstBucket(bucket: SidebarStatusKeyState | null): boolean {
  return bucket === "needs_input" || bucket === "failed";
}

function time(date: Date | null): number | null {
  const value = date?.getTime();
  return value === undefined || !Number.isFinite(value) ? null : value;
}

/**
 * The order the lists in a thread's cards follow. Need decides the group, in the sidebar's status
 * order: what asks for the owner, then what failed, then what is ready to review, what is
 * working, what is waiting, and what is done. Inside urgent groups (`needs_input` and `failed`)
 * the oldest is first so the item waiting longest for human intervention sits at the top; inside
 * all other groups the newest is first by when the row entered its state, so a row moves only
 * when its state changes. Rows without a time come after timed ones, and rows with the same time
 * keep the order they were given.
 */
export function orderCardRows<T>(rows: readonly T[], orderOf: (row: T) => CardRowOrder): T[] {
  return rows
    .map((row, index) => {
      const order = orderOf(row);
      return {
        row,
        index,
        bucket: order.bucket,
        rank: rank(order.bucket),
        time: time(order.enteredAt),
      };
    })
    .sort((left, right) => {
      if (left.rank !== right.rank) return left.rank - right.rank;
      if (left.time !== right.time) {
        if (left.time === null) return 1;
        if (right.time === null) return -1;
        return isOldestFirstBucket(left.bucket) ? left.time - right.time : right.time - left.time;
      }
      return left.index - right.index;
    })
    .map((entry) => entry.row);
}

/** How many ended rows a list shows before it folds them behind one line. */
export const ENDED_FOLD_THRESHOLD = 3;

/**
 * Whether a list folds its ended rows behind one line that names the newest: only while a row
 * above them still asks for the owner or is working, and only once there are more of them than
 * the threshold. A list with nothing live shows everything, because the ended rows are all it has.
 */
export function foldsEndedRows(live: number, ended: number): boolean {
  return live > 0 && ended > ENDED_FOLD_THRESHOLD;
}
