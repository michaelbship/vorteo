import { formatResetIn } from "./format";

/** One limit the ring shows: the account's own, or the thread's model's own. */
export interface RingLimit {
  /** "Personal" for the account; "Fable" for a model. */
  name: string;
  remaining: number;
  resetsAt?: string | null;
}

export interface RingReading {
  /** The account's own limit: the left half, drawn thick. */
  account: RingLimit | null;
  /** The thread's model's own limit, when it has one: the right half, drawn thin. */
  model: RingLimit | null;
  /** The percent in the middle, or null without a reading. */
  value: number | null;
}

const isOut = (limit: RingLimit) => limit.remaining <= 0;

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
  return { account, model, value: middleValue(account, model) };
}

/** "back in 2 days" for a used-up limit with a known reset. */
function backLine(limit: RingLimit): string | null {
  const back = formatResetIn(limit.resetsAt);
  return back ? `back ${back}` : null;
}

function spokenLimit(limit: RingLimit, name: string): string[] {
  if (!isOut(limit)) return [`${name} ${Math.round(limit.remaining)} percent left`];
  return [`${name} used up`, backLine(limit)].filter((part) => part !== null);
}

function spokenParts(ring: RingReading): string[] {
  const { account, model } = ring;
  if (account && model)
    return [...spokenLimit(account, "account"), ...spokenLimit(model, model.name)];
  if (ring.value === null) return ["usage unavailable"];
  const only = account ?? model;
  const back = only && isOut(only) ? backLine(only) : null;
  return [`${Math.round(ring.value)} percent remaining`, back].filter((part) => part !== null);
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
  if (!isOut(limit)) return `${limit.name} ${Math.round(limit.remaining)}% left`;
  return [`${limit.name} used up`, backLine(limit)].filter((part) => part !== null).join(" · ");
}

/**
 * The detail shown on hover, or a held press on a phone: each limit's room, and when a used-up
 * one is back, such as "Left · Personal 82% left" and "Right · Fable used up · back in 3 days".
 */
export function ringDetail(ring: RingReading): string[] {
  if (!ring.account || !ring.model) {
    const only = ring.account ?? ring.model;
    return only ? [shownLimit(only)] : [];
  }
  return [`Left · ${shownLimit(ring.account)}`, `Right · ${shownLimit(ring.model)}`];
}
