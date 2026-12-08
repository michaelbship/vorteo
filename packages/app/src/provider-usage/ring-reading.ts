import { formatResetIn, formatResetShort } from "./format";

/** One limit the ring shows: the account's own, or the thread's model's own. */
export interface RingLimit {
  /** "Personal" for the account; "Fable" for a model. */
  name: string;
  remaining: number;
  resetsAt?: string | null;
}

export interface RingReading {
  /** The account's own limit: the thick ring, or the left half. */
  account: RingLimit | null;
  /** The thread's model's own limit, when it has one: the thin ring, or the right half. */
  model: RingLimit | null;
  /** The percent in the middle, or null without a reading. */
  value: number | null;
  /** With nothing left to use, the middle says when the account is back instead, such as "2d". */
  backIn: string | null;
}

const isOut = (limit: RingLimit | null) => limit !== null && limit.remaining <= 0;

/**
 * The number in the middle is the account's room, the thing to watch. When the account is out
 * but the model's own limit is not, it is the model's room instead, so the ring never shows a
 * zero while one of the two still has room.
 */
function middleValue(account: RingLimit | null, model: RingLimit | null): number | null {
  if (!account) return model?.remaining ?? null;
  if (model && isOut(account) && !isOut(model)) return model.remaining;
  return account.remaining;
}

/** Every limit shown is used up: both, or the only one. */
function nothingLeft(account: RingLimit | null, model: RingLimit | null): boolean {
  const shown = [account, model].filter((limit) => limit !== null);
  return shown.length > 0 && shown.every(isOut);
}

export function ringReading(account: RingLimit | null, model: RingLimit | null): RingReading {
  const backAt = account?.resetsAt ?? model?.resetsAt;
  return {
    account,
    model,
    value: middleValue(account, model),
    backIn: nothingLeft(account, model) ? formatResetShort(backAt) : null,
  };
}

function spokenLimit(limit: RingLimit, name: string): string {
  return isOut(limit) ? `${name} used up` : `${name} ${Math.round(limit.remaining)} percent left`;
}

/**
 * ", account 82 percent left, Fable used up": the spoken ring names both limits, then why the
 * reading may not be current, such as "Last known usage".
 */
export function ringSpokenLabel(ring: RingReading, status?: string | null): string {
  const { account, model } = ring;
  const parts =
    account && model
      ? [spokenLimit(account, "account"), spokenLimit(model, model.name)]
      : [ring.value === null ? "usage unavailable" : `${Math.round(ring.value)} percent remaining`];
  const back = nothingLeft(account, model)
    ? formatResetIn(account?.resetsAt ?? model?.resetsAt)
    : null;
  if (back) parts.push(`back ${back}`);
  if (status) parts.push(status);
  return `, ${parts.join(", ")}`;
}

function shownLimit(limit: RingLimit): string {
  return isOut(limit)
    ? `${limit.name} used up`
    : `${limit.name} ${Math.round(limit.remaining)}% left`;
}

/** The hover text that says which ring is which, for example "Thick ring · Personal 82% left". */
export function ringLegend(
  ring: RingReading,
  places: { account: string; model: string },
): string[] {
  if (!ring.account || !ring.model) {
    const only = ring.account ?? ring.model;
    return only ? [shownLimit(only)] : [];
  }
  return [
    `${places.account} · ${shownLimit(ring.account)}`,
    `${places.model} · ${shownLimit(ring.model)}`,
  ];
}
