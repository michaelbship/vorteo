import { createHash } from "node:crypto";
import {
  ACCOUNT_ORDER_MAX_ROWS,
  ACCOUNT_ORDER_VERSION,
  type AccountOrder,
} from "@getpaseo/protocol/account-order";
import { UNSET_ACCOUNT_ORDER_MOVES } from "@getpaseo/protocol/installation-settings";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";

/** The order as the move rule reads it; there is always one, possibly with moves off. */
export interface AccountOrderReading {
  readonly kind: "stored";
  /** Changes whenever the order or its setting changes. */
  readonly revision: number;
  readonly order: AccountOrder;
}

/** Where the move rule, the status read and the end-of-order decision read the order. */
export interface AccountOrderSource {
  read(): Promise<AccountOrderReading>;
}

/**
 * The owner's one account order, as this daemon sees it. Settings orders provider families by
 * rank and the accounts inside a family by their place in the shared provider definitions; the
 * coordinator projects that as each account's `order` (family rank plus place over 100). So the
 * daemon sorts its own accounts by `order`, and accounts without one follow in the order the
 * coordinator projected them. Whether moves are on, and what happens after the last account,
 * come from the shared `accountOrderMoves` setting. Nothing is read from or written to
 * `account-order.json`, which is retired.
 *
 * KNOWN-LIMITATION(account-order-family-ties): after an older app reorders families it rewrites
 * whole ranks, so accounts in one family tie and fall back to projection order, which follows
 * the shared definitions array; accepted because that array is the order this rule names and an
 * older app cannot reorder accounts within a family; to close: project the place explicitly.
 */
export function readSharedAccountOrder(config: MutableDaemonConfig): AccountOrderReading {
  const moves = config.accountOrderMoves ?? UNSET_ACCOUNT_ORDER_MOVES;
  const accounts = Object.entries(config.providers ?? {})
    .map(([id, provider], index) => ({ id, provider, index }))
    .filter(({ provider }) => !provider.removed && provider.enabled !== false);
  accounts.sort(
    (left, right) =>
      settingsOrder(left.provider.order) - settingsOrder(right.provider.order) ||
      left.index - right.index,
  );
  const order: AccountOrder = {
    version: ACCOUNT_ORDER_VERSION,
    enabled: moves.enabled,
    afterLast: moves.afterLast,
    rows: accounts.slice(0, ACCOUNT_ORDER_MAX_ROWS).map(({ id }) => ({ account: id })),
  };
  return { kind: "stored", revision: orderRevision(order), order };
}

/**
 * The projected Settings order. The daemon's provider entries pass unknown keys through, so the
 * value is checked here; an account without one sorts after every ranked account.
 */
function settingsOrder(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

/**
 * A number that changes whenever the order or its setting changes, so a move planned on one
 * order is refused once the owner has changed it.
 */
function orderRevision(order: AccountOrder): number {
  const digest = createHash("sha256").update(JSON.stringify(order)).digest();
  return digest.readUInt32BE(0);
}

/** The order source the move rule, the status read and the end-of-order decision read. */
export function createSharedAccountOrder(getConfig: () => MutableDaemonConfig): AccountOrderSource {
  return { read: async () => readSharedAccountOrder(getConfig()) };
}
