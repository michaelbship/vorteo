import {
  ACCOUNT_ORDER_VERSION,
  parseAccountOrder,
  type AccountOrder,
  type AccountOrderAfterLastChoice,
  type AccountOrderRow,
} from "@getpaseo/protocol/account-order";
import type { QuotaAccount } from "./global-quota";

/**
 * The Quotas panel's editable copy of the owner's account order. The daemon stores the order
 * (`usage.account_order.*`); this module only shapes it for the panel and back.
 */

/** The server's move rule treats 1% or less left as out of room. */
export const ORDER_LOW_REMAINING_PCT = 1;

/** Gateway accounts are pay-per-use and report no usage meter. */
const GATEWAY_PROVIDER_PREFIX = "gateway-account-";

/** One account the owner can place in the order. */
export interface OrderCandidate {
  /** `installationProviderReference`, the key the order stores. */
  ref: string;
  providerId: string;
  name: string;
  /** A gateway has no meter, so its capacity is unknown and it is never seeded. */
  kind: "subscription" | "gateway";
  /** The account's usage, when it reports any. */
  quota: QuotaAccount | null;
}

export interface OrderDraft {
  enabled: boolean;
  afterLast: AccountOrderAfterLastChoice;
  /** Refs in order, first to last. */
  refs: string[];
  /** Stored per-row reset choices, kept as they were so a save never drops them. */
  resets: Record<string, AccountOrderRow["resets"]>;
}

export function isGatewayProvider(providerId: string): boolean {
  return providerId.startsWith(GATEWAY_PROVIDER_PREFIX);
}

/**
 * The stored order as a draft. With nothing stored, the order is off and seeded with the
 * subscriptions in the panel's order; a gateway joins only when the owner adds it.
 */
export function draftFromOrder(
  stored: AccountOrder | null,
  candidates: readonly OrderCandidate[],
): OrderDraft {
  if (!stored) {
    return {
      enabled: false,
      afterLast: "wait",
      refs: candidates.filter((entry) => entry.kind === "subscription").map((entry) => entry.ref),
      resets: {},
    };
  }
  const resets: OrderDraft["resets"] = {};
  for (const row of stored.rows) if (row.resets) resets[row.account] = row.resets;
  return {
    enabled: stored.enabled,
    afterLast: stored.afterLast,
    refs: stored.rows.map((row) => row.account),
    resets,
  };
}

/** The draft in the only shape a daemon stores; throws a readable error if it is invalid. */
export function orderFromDraft(draft: OrderDraft): AccountOrder {
  return parseAccountOrder({
    version: ACCOUNT_ORDER_VERSION,
    enabled: draft.enabled,
    rows: draft.refs.map((account) =>
      draft.resets[account] ? { account, resets: draft.resets[account] } : { account },
    ),
    afterLast: draft.afterLast,
  });
}

export function moveRef(draft: OrderDraft, ref: string, delta: -1 | 1): OrderDraft {
  const from = draft.refs.indexOf(ref);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= draft.refs.length) return draft;
  const refs = [...draft.refs];
  [refs[from], refs[to]] = [refs[to], refs[from]];
  return { ...draft, refs };
}

export function addRef(draft: OrderDraft, ref: string): OrderDraft {
  return draft.refs.includes(ref) ? draft : { ...draft, refs: [...draft.refs, ref] };
}

export function removeRef(draft: OrderDraft, ref: string): OrderDraft {
  return { ...draft, refs: draft.refs.filter((entry) => entry !== ref) };
}

export function sameDraft(left: OrderDraft, right: OrderDraft): boolean {
  return (
    left.enabled === right.enabled &&
    left.afterLast === right.afterLast &&
    left.refs.length === right.refs.length &&
    left.refs.every((ref, index) => right.refs[index] === ref)
  );
}

export type RowRoom = "room" | "out" | "unknown" | "missing";

export interface OrderRowView {
  ref: string;
  position: number;
  candidate: OrderCandidate | null;
  room: RowRoom;
  /** Remaining percent in the limiting window, when measured. */
  remaining: number | null;
  /** When an out-of-room account's limiting window resets. */
  resetsAt: string | null;
  marker: "now" | "next" | null;
}

export interface OrderView {
  rows: OrderRowView[];
  /** Accounts not in the order: they take no moved thread. */
  outside: OrderCandidate[];
  now: OrderRowView | null;
  next: OrderRowView | null;
  /** No measured row after the current one has room. */
  atEnd: boolean;
}

function roomOf(candidate: OrderCandidate | null): RowRoom {
  if (!candidate) return "missing";
  if (candidate.kind === "gateway") return "unknown";
  const quota = candidate.quota;
  if (!quota || quota.disconnected || quota.failing || quota.remaining === null) return "unknown";
  return quota.remaining > ORDER_LOW_REMAINING_PCT ? "room" : "out";
}

/**
 * Where threads run now and where they move next, as the panel can tell from usage readings.
 * Now is the first row with room; next is the first later row with room. A gateway or a row
 * without a reading is never chosen automatically, matching the server's move rule.
 */
export function orderView(draft: OrderDraft, candidates: readonly OrderCandidate[]): OrderView {
  const byRef = new Map(candidates.map((entry) => [entry.ref, entry]));
  const rows: OrderRowView[] = draft.refs.map((ref, position) => {
    const candidate = byRef.get(ref) ?? null;
    const room = roomOf(candidate);
    return {
      ref,
      position,
      candidate,
      room,
      remaining: candidate?.quota?.remaining ?? null,
      resetsAt: room === "out" ? (candidate?.quota?.resetsAt ?? null) : null,
      marker: null,
    };
  });
  const now = rows.find((row) => row.room === "room") ?? null;
  const next = now
    ? (rows.find((row) => row.position > now.position && row.room === "room") ?? null)
    : null;
  if (now) now.marker = "now";
  if (next) next.marker = "next";
  const inOrder = new Set(draft.refs);
  return {
    rows,
    outside: candidates.filter((entry) => !inOrder.has(entry.ref)),
    now,
    next,
    atEnd: next === null,
  };
}

/** What happens when no row in the order has room, in the owner's words. */
export function endOfOrderText(afterLast: AccountOrderAfterLastChoice): string {
  return afterLast === "ask" ? "Ask me once what to do" : "Wait for the first reset, then carry on";
}

/** The candidates: every metered account, plus configured gateways (unknown capacity). */
export function orderCandidates(input: {
  accounts: readonly QuotaAccount[];
  gateways: readonly { providerId: string; name: string }[];
  refOf: (providerId: string) => string;
}): OrderCandidate[] {
  const metered = input.accounts
    .filter((account) => !isGatewayProvider(account.providerId))
    .map(
      (account): OrderCandidate => ({
        ref: input.refOf(account.providerId),
        providerId: account.providerId,
        name: account.name,
        kind: "subscription",
        quota: account,
      }),
    );
  const gateways = input.gateways.map(
    (gateway): OrderCandidate => ({
      ref: input.refOf(gateway.providerId),
      providerId: gateway.providerId,
      name: gateway.name,
      kind: "gateway",
      quota: null,
    }),
  );
  return [...metered, ...gateways];
}
