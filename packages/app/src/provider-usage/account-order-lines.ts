import type { AccountOrderStatus } from "@getpaseo/protocol/account-order";

/**
 * The plain lines at the top of the Quotas account order card. "First with room" is the first
 * account in the order with room, which is not always where threads run: the move rule moves a
 * thread only off an account that runs low, and never back up the order. So the card names where
 * the daemon counts threads now, separately.
 */
export interface AccountOrderLines {
  threadsOn: string;
  firstWithRoom: string;
  nextWithRoom: string;
  stays: string;
}

/** Threads never move back up the order; said once, plainly. */
export const STAYS_LINE =
  "Threads stay on their account until it runs low; they never move back up the order.";

export function accountOrderLines(
  status: AccountOrderStatus,
  nameOf: (row: AccountOrderStatus["rows"][number]) => string,
): AccountOrderLines {
  const busy = status.rows
    .filter((row) => row.threads > 0)
    .sort((left, right) => right.threads - left.threads);
  const shown = busy.slice(0, 2).map((row) => `${nameOf(row)} (${row.threads})`);
  const more = busy.length > 2 ? ` and ${busy.length - 2} more` : "";
  const first = status.rows.find((row) => row.account === status.now);
  const next = status.rows.find((row) => row.account === status.next);
  return {
    threadsOn: busy.length ? `Threads on: ${shown.join(", ")}${more}` : "Threads on: none yet",
    firstWithRoom: first
      ? `First with room: ${nameOf(first)}`
      : "First with room: no account in the order has room",
    nextWithRoom: next ? `Next with room: ${nameOf(next)}` : "Next with room: none",
    stays: STAYS_LINE,
  };
}
