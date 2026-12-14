import type { ProfileSwitchRecord } from "../profile-switch/history.js";

/**
 * What the current session may look up of its thread's earlier history.
 * - `all`: everything the thread recorded.
 * - `this-provider`: only what followed the latest switch between vendors; the rest stays out.
 * - `off`: nothing; the owner turned lookups off for the thread.
 */
export type HistoryLookupScope = "all" | "this-provider" | "off";

/** Why history from another vendor stays out. */
export type HistoryLookupWithheldReason = "owner-declined" | "no-owner-answer" | "unrecorded";

export interface HistoryLookupAccess {
  scope: HistoryLookupScope;
  /** The thread's latest switch, whose marker shows the access and offers to turn it off. */
  latestSwitchId?: string;
  /** The owner declined lookups on some earlier switch, so the next question starts at no. */
  declinedBefore?: true;
  /** With `this-provider`: the switch between vendors; everything before its marker stays out. */
  boundary?: { switchId: string; from: string; to: string; reason: HistoryLookupWithheldReason };
  /** Some switch moved the thread to another vendor, so the question of lookups across matters. */
  crossedVendor?: true;
}

/**
 * Whether a switch moved the thread to another vendor. A switch recorded before lookups existed
 * stayed with one vendor only if it carried the native session, which needs both accounts on one
 * service, or kept both the account and the model; any other counts as a move to another vendor
 * that nobody answered.
 */
function changedVendor(record: ProfileSwitchRecord): boolean {
  if (record.historyLookup) return !record.historyLookup.sameVendor;
  const { from, to, nativeSession } = record.marker;
  const kept = from.provider === to.provider && (from.model ?? null) === (to.model ?? null);
  return !(nativeSession || kept);
}

/**
 * A switch recorded before lookups existed that the rule above counts as a move to another
 * vendor. The daemon can judge it from the accounts it names, as it judges a new switch.
 */
export function needsVendorJudgement(record: ProfileSwitchRecord): boolean {
  return !record.historyLookup && changedVendor(record);
}

function withheldReason(record: ProfileSwitchRecord): HistoryLookupWithheldReason {
  if (!record.historyLookup || record.historyLookup.inferred) return "unrecorded";
  return record.historyLookup.ownerAllowed === false ? "owner-declined" : "no-owner-answer";
}

/**
 * Decided from the daemon's own switch records, never from the session or the request.
 * History recorded on the current vendor is always available (nothing new is exposed). History
 * from before the latest switch between vendors is available only when the owner allowed it in
 * that switch's confirmation. Once the owner turns lookups off, nothing is available again.
 */
export function resolveHistoryLookupAccess(
  switches: readonly ProfileSwitchRecord[] | undefined,
): HistoryLookupAccess {
  const all = switches ?? [];
  const latest = all.at(-1);
  const declined = all.some((record) => record.historyLookup?.ownerAllowed === false);
  const base = {
    ...(latest ? { latestSwitchId: latest.marker.switchId } : {}),
    ...(declined ? { declinedBefore: true as const } : {}),
  };
  if (all.some((record) => record.historyLookup?.turnedOffAt !== undefined)) {
    return { ...base, scope: "off" };
  }
  const crossing = all.findLast(changedVendor);
  if (!crossing) return { ...base, scope: "all" };
  if (crossing.historyLookup?.ownerAllowed === true) {
    return { ...base, scope: "all", crossedVendor: true };
  }
  return {
    ...base,
    scope: "this-provider",
    crossedVendor: true,
    boundary: {
      switchId: crossing.marker.switchId,
      from: crossing.marker.from.provider,
      to: crossing.marker.to.provider,
      reason: withheldReason(crossing),
    },
  };
}

/** The latest switch record with lookups turned off. Earlier records keep what they decided. */
export function turnOffHistoryLookups(
  switches: readonly ProfileSwitchRecord[],
  at: string,
): ProfileSwitchRecord[] {
  const latest = switches.at(-1);
  if (!latest) throw new Error("This thread has not switched accounts.");
  const decision = latest.historyLookup ?? { sameVendor: !changedVendor(latest) };
  if (decision.turnedOffAt !== undefined) return [...switches];
  return [...switches.slice(0, -1), { ...latest, historyLookup: { ...decision, turnedOffAt: at } }];
}
