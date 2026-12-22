import { formatResetIn } from "./format";
import { familyName, type quotaReading } from "./quota-reading";
import type { ProviderUsageWindow } from "./types";

/** One limit the ring shows: the account's own, or the thread's model's own. */
export interface RingLimit {
  /** Account name (e.g. "Home") for the account; model family (e.g. "Fable") for a model. */
  name: string;
  remaining: number;
  resetsAt?: string | null;
}

export interface RingReading {
  /** The account's own limit: the left half, drawn thick. Null when the account reported none. */
  account: RingLimit | null;
  /** The thread's model's own limit, when it has one: the right half, drawn thin. */
  model: RingLimit | null;
  /** The whole percent in the middle, or null without a reading. */
  value: number | null;
  /** Nothing can run: the account is used up, or the only limit shown is. The number reads red. */
  exhausted: boolean;
}

/** Remaining percent at or below which a ring arc or value reads warm amber (matches 70%+ used). */
export const RING_LOW_THRESHOLD = 30;

function isOut(limit: RingLimit): boolean {
  return limit.remaining <= 0;
}

/** Warm warning tone once 70% or more is used, while still leaving solid red strictly for empty. */
export function isRingLimitLow(limit: RingLimit): boolean {
  return limit.remaining > 0 && limit.remaining <= RING_LOW_THRESHOLD;
}

/** A whole percent to show: anything above 0 and below 1 shows as 1, so only empty reads 0. */
export function wholePercent(remaining: number): number {
  return remaining > 0 ? Math.max(1, Math.round(remaining)) : 0;
}

/** A reading from 0 to 100; anything else is no reading. */
function readable(limit: RingLimit | null): RingLimit | null {
  if (!limit || !Number.isFinite(limit.remaining)) return null;
  return { ...limit, remaining: Math.max(0, Math.min(100, limit.remaining)) };
}

/**
 * The number in the middle is what the thread can still use: the lower of the two while both
 * have room, and the account's once only the model is used up. Once the account is used up it is
 * zero, since no model can run, whatever the model's own limit has left.
 */
function middleValue(account: RingLimit | null, model: RingLimit | null): number | null {
  if (!account || !model) return (account ?? model)?.remaining ?? null;
  if (isOut(account)) return 0;
  if (isOut(model)) return account.remaining;
  return Math.min(account.remaining, model.remaining);
}

export function ringReading(account: RingLimit | null, model: RingLimit | null): RingReading {
  const shownAccount = readable(account);
  const shownModel = readable(model);
  const middle = middleValue(shownAccount, shownModel);
  const deciding = shownAccount ?? shownModel;
  return {
    account: shownAccount,
    model: shownModel,
    value: middle === null ? null : wholePercent(middle),
    exhausted: deciding !== null && isOut(deciding),
  };
}

function windowToRingLimit(window: ProviderUsageWindow | null, name: string): RingLimit | null {
  if (!window || window.remainingPct === undefined || window.remainingPct === null) return null;
  return { name, remaining: window.remainingPct, resetsAt: window.resetsAt };
}

/**
 * Maps a `quotaReading` into the split ring's account + model halves. Without an account-wide
 * window, the thread's own model shows alone, or "?" without one; another model's limit is never
 * shown as the account's.
 */
export function ringReadingFromQuota(
  reading: Pick<ReturnType<typeof quotaReading>, "accountWindow" | "modelWindow">,
  accountName?: string | null,
): RingReading {
  const name = accountName?.trim() || "Account";
  const family = reading.modelWindow?.claudeModelFamily;
  const model = windowToRingLimit(reading.modelWindow, family ? familyName(family) : "Model");
  return ringReading(windowToRingLimit(reading.accountWindow, name), model);
}

/** "back in 2 days" for a used-up limit with a known reset. */
function backLine(limit: RingLimit): string | null {
  const back = formatResetIn(limit.resetsAt);
  return back ? `back ${back}` : null;
}

function spokenLimit(limit: RingLimit, name: string): string[] {
  if (!isOut(limit)) return [`${name} ${wholePercent(limit.remaining)} percent left`];
  return [`${name} used up`, backLine(limit)].filter((part) => part !== null);
}

function spokenParts(ring: RingReading): string[] {
  const { account, model } = ring;
  if (account && model)
    return [...spokenLimit(account, "account"), ...spokenLimit(model, model.name)];
  // The model's limit alone, when the account reported none, is named as the model's.
  if (model) return spokenLimit(model, model.name);
  if (ring.value === null) return ["usage unavailable"];
  const back = account && isOut(account) ? backLine(account) : null;
  return [`${ring.value} percent remaining`, back].filter((part) => part !== null);
}

/**
 * ", account 82 percent left, Fable used up, back in 3 days": the spoken ring names both limits,
 * when a used-up one is back, then why the reading may not be current, such as "Last known usage".
 */
export function ringSpokenLabel(ring: RingReading, status?: string | null): string {
  const parts = spokenParts(ring);
  if (status) parts.push(status);
  return `, ${parts.join(", ")}`;
}

function shownLimit(limit: RingLimit): string {
  if (!isOut(limit)) return `${limit.name} ${wholePercent(limit.remaining)}% left`;
  return [`${limit.name} used up`, backLine(limit)].filter((part) => part !== null).join(" · ");
}

/**
 * The detail shown on hover, or a held press on a phone: each limit's room, when a used-up one is
 * back, and why the reading may not be current, such as "Left · Home 82% left", "Right · Fable
 * used up · back in 3 days" and "Last known usage".
 */
export function ringDetail(ring: RingReading, status?: string | null): string[] {
  const { account, model } = ring;
  const limits =
    account && model
      ? [`Left · ${shownLimit(account)}`, `Right · ${shownLimit(model)}`]
      : [account ?? model].filter((limit) => limit !== null).map(shownLimit);
  return limits.length > 0 && status ? [...limits, status] : limits;
}
