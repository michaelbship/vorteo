import type { AccountOrder, AccountOrderAfterLastChoice } from "@getpaseo/protocol/account-order";
import type { ProviderUsageWindow } from "@getpaseo/protocol/messages";
import { ACCOUNT_READING_MAX_AGE_MS } from "../../factory/project/account-choice.js";

const LOW_REMAINING_PCT = 1;
export const NATURAL_RESET_WAIT_MS = 15 * 60_000;

export interface RowFacts {
  readonly ref: string;
  readonly providerId: string;
  readonly providerType: string;
  /** Enabled, signed in, ready and available in this environment. */
  readonly ready: boolean;
  /** Model the account is confirmed to serve exactly, including any provider aliases. */
  readonly exactModel: string | null;
  /** Unknown billing and paid fallback require a separate manual choice. */
  readonly route: "subscription" | "manual";
  /** Freshness is checked here. Windows must already be scoped to the thread's model. */
  readonly usage: {
    readonly fetchedAt: string;
    readonly windows: readonly ProviderUsageWindow[];
  } | null;
  /** An active recorded stop or hold scoped to this thread's model. */
  readonly stop: { readonly resetsAt: string | null } | null;
}

export interface ThreadAtBoundary {
  readonly providerId: string;
  readonly providerType: string;
  readonly model: string | null;
  /** Accounts the thread left automatically and when it may return to them. */
  readonly leftUntil: ReadonlyMap<string, number>;
}

interface Binding {
  readonly windowId: string;
  readonly label: string;
  readonly remainingPct: number;
  readonly resetsAt: string | null;
}

export type Capacity =
  | { readonly kind: "unmeasured" }
  | { readonly kind: "room" }
  | {
      readonly kind: "limited";
      readonly exhausted: boolean;
      readonly binding: Binding | null;
      readonly resetAtMs: number | null;
    };

export type MoveDecision =
  | {
      readonly kind: "stay";
      readonly reason: "order-off" | "left-out" | "room" | "unmeasured" | "resets-soon" | "no-room";
    }
  | {
      readonly kind: "move";
      readonly fromRow: number;
      readonly toRow: number;
      readonly toProviderId: string;
      readonly model: string;
      readonly why: "below" | "out";
      readonly binding: Binding | null;
      readonly fromResetsAt: string | null;
    }
  | {
      readonly kind: "wait";
      readonly afterLast: AccountOrderAfterLastChoice;
      readonly earliestResetAt: string | null;
    };

interface MoveInput {
  readonly order: AccountOrder | null;
  readonly rows: readonly RowFacts[];
  readonly thread: ThreadAtBoundary;
  readonly nowMs: number;
}

/** Selects a route for an idle ordinary thread. The caller owns dispatch and account switching. */
export function decideMove({ order, rows, thread, nowMs }: MoveInput): MoveDecision {
  if (!order?.enabled) return { kind: "stay", reason: "order-off" };
  const rowByRef = new Map(rows.map((row) => [row.ref, row]));
  const ordered = order.rows.map(({ account }) => rowByRef.get(account));
  const fromRow = ordered.findIndex((row) => row?.providerId === thread.providerId);
  const here = ordered[fromRow];
  if (!here) return { kind: "stay", reason: "left-out" };
  if (!here.ready || here.providerType !== thread.providerType)
    return { kind: "stay", reason: "unmeasured" };

  const current = capacityOf(here, nowMs);
  if (current.kind !== "limited") return { kind: "stay", reason: current.kind };
  if (current.resetAtMs !== null && current.resetAtMs - nowMs <= NATURAL_RESET_WAIT_MS)
    return { kind: "stay", reason: "resets-soon" };

  const model = thread.model;
  let earliestReset = current.resetAtMs ?? Infinity;
  if (model !== null) {
    for (const [toRow, row] of ordered.entries()) {
      if (!row || !eligibleDestination(row, thread, model)) continue;
      const capacity = capacityOf(row, nowMs);
      const cooldown = thread.leftUntil.get(row.providerId) ?? 0;
      if (capacity.kind === "room" && cooldown <= nowMs) {
        return {
          kind: "move",
          fromRow,
          toRow,
          toProviderId: row.providerId,
          model,
          why: current.exhausted ? "out" : "below",
          binding: current.binding,
          fromResetsAt: isoTime(current.resetAtMs),
        };
      }
      earliestReset = Math.min(earliestReset, nextAvailability(capacity, cooldown));
    }
  }
  if (!current.exhausted) return { kind: "stay", reason: "no-room" };
  return { kind: "wait", afterLast: order.afterLast, earliestResetAt: isoTime(earliestReset) };
}

export function eligibleDestination(
  row: RowFacts,
  thread: ThreadAtBoundary,
  model: string,
): boolean {
  return (
    row.ready &&
    row.providerId !== thread.providerId &&
    row.providerType === thread.providerType &&
    row.exactModel === model &&
    row.route === "subscription"
  );
}

export function capacityOf(row: RowFacts, nowMs: number): Capacity {
  const windows = measuredWindows(row.usage, nowMs);
  const limits = windows.filter(({ remainingPct }) => remainingPct <= LOW_REMAINING_PCT);
  const binding = limits.reduce<Binding | null>(
    (current, window) =>
      current === null || window.remainingPct < current.remainingPct ? window : current,
    null,
  );
  const resets = limits.map(({ resetsAt }) => resetsAt);
  if (row.stop) resets.push(row.stop.resetsAt);
  if (resets.length > 0) {
    return {
      kind: "limited",
      exhausted: row.stop !== null || binding?.remainingPct === 0,
      binding,
      resetAtMs: latestKnownReset(resets, nowMs),
    };
  }
  const fullyMeasured = windows.length > 0 && windows.length === row.usage?.windows.length;
  return { kind: fullyMeasured ? "room" : "unmeasured" };
}

function measuredWindows(usage: RowFacts["usage"], nowMs: number): Binding[] {
  if (!usage) return [];
  const observedAt = Date.parse(usage.fetchedAt);
  const age = nowMs - observedAt;
  if (!Number.isFinite(age) || age < 0 || age > ACCOUNT_READING_MAX_AGE_MS) return [];

  const measured: Binding[] = [];
  for (const { id, label, remainingPct, usedPct, resetsAt } of usage.windows) {
    const remaining = remainingPct ?? (usedPct === 100 ? 0 : null);
    if (remaining === null || !Number.isFinite(remaining) || remaining < 0 || remaining > 100)
      continue;
    const reset = Date.parse(resetsAt ?? "");
    // A sample taken before a reset no longer establishes either exhaustion or headroom.
    if (observedAt <= reset && reset <= nowMs) continue;
    measured.push({ windowId: id, label, remainingPct: remaining, resetsAt: resetsAt ?? null });
  }
  return measured;
}

function latestKnownReset(resets: readonly (string | null)[], nowMs: number): number | null {
  const times = resets.map((reset) => Date.parse(reset ?? ""));
  return times.every((time) => time > nowMs) ? Math.max(...times) : null;
}

function nextAvailability(capacity: Capacity, cooldown: number): number {
  if (capacity.kind === "room") return cooldown;
  if (capacity.kind === "limited" && capacity.resetAtMs !== null)
    return Math.max(capacity.resetAtMs, cooldown);
  return Infinity;
}

function isoTime(timestamp: number | null): string | null {
  return timestamp !== null && Number.isFinite(timestamp)
    ? new Date(timestamp).toISOString()
    : null;
}
