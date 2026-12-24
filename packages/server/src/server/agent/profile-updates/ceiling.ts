import { isDeepStrictEqual } from "node:util";
import type { ProviderAncestry } from "@getpaseo/protocol/provider-preferences";
import {
  buildComparison,
  effectiveFeatureValues,
  liveModeId,
  withProviderType,
  type CeilingAgentRecord,
} from "../access-ceiling/admit.js";
import {
  attendedClass,
  compareChildAccess,
  FEATURE_TABLE,
  resolveChildTier,
  type DaemonAssertions,
  type RequestedChildAccess,
} from "../access-ceiling/levels.js";

/**
 * The mode's own tier, for spotting a narrowing only. What answers a thread's prompts and what
 * configuration it loads are the thread's, the same before and after an update, so whether an
 * update narrows is judged on the modes alone. Never used to let an increase through: that
 * takes the access table's truthful assertions (buildComparison).
 */
const MODE_ONLY: DaemonAssertions = {
  supervisorModeAuthoritative: true,
  childModeAuthoritative: true,
  childPromptsAnsweredBy: "owner",
  childLoadsSupervisorWritableConfig: false,
};

export interface ProfileUpdateAccessChange {
  /** Set when the update changes the thread's permission mode (`null` clears it). */
  modeId?: string | null;
  /** Set when the update replaces the thread's feature values. */
  featureValues?: Record<string, unknown>;
}

/**
 * A thread another agent started may not be raised above that agent by a saved profile's update.
 * The check fails closed. A change that clearly narrows the thread goes through: both modes known
 * and the tier no higher, adding no attended class, features only switched off or only neutral
 * ones changed. Anything else goes through only when the access ceiling allows the thread
 * afterwards with the table's truthful assertions: an agent can answer this thread's prompts, so
 * an asking thread counts as unattended, and in practice only an unattended supervisor allows a
 * raise. `onlyOwnerAnswers` is for a thread whose prompts only the owner
 * can answer (an import hold); nothing sets it yet. Returns the sentence to show, or null.
 */
export async function profileUpdateCeilingRefusal(input: {
  supervisor: CeilingAgentRecord | null;
  child: CeilingAgentRecord;
  targetProvider?: CeilingAgentRecord["provider"];
  change: ProfileUpdateAccessChange;
  serverId?: string;
  /** Only the owner can answer this thread's prompts (an import hold). */
  onlyOwnerAnswers?: boolean;
  /** The settings' provider accounts, to name each side by provider type before the lookup. */
  providers?: Readonly<Record<string, ProviderAncestry>>;
  /** What changes the thread, for the refusal's wording. */
  action?: "update" | "switch";
}): Promise<string | null> {
  const providers = input.providers ?? {};
  const supervisor = input.supervisor ? withProviderType(input.supervisor, providers) : null;
  const child = withProviderType(input.child, providers);
  const { change } = input;
  if (change.modeId === undefined && change.featureValues === undefined) return null;
  const featureValues =
    change.featureValues !== undefined ? change.featureValues : effectiveFeatureValues(child);
  const modeId = change.modeId !== undefined ? change.modeId : liveModeId(child);
  const provider = input.targetProvider ?? child.provider;
  const next = withProviderType(
    {
      ...child,
      provider,
      currentModeId: modeId,
      runtimeInfo: undefined,
      features: undefined,
      config: { ...child.config, provider, modeId: modeId ?? undefined, featureValues },
    },
    providers,
  );
  const dependencies = { serverId: input.serverId };
  const [before, after] = await Promise.all([
    buildComparison(dependencies, child, child),
    buildComparison(dependencies, child, next),
  ]);
  // A clear narrowing needs no supervisor: it cannot give the thread anything it did not have.
  if (isClearNarrowing(before.child, after.child)) return null;
  if (!supervisor) {
    return input.action === "switch"
      ? "This thread was started by another agent that is not running, so the access this switch gives it cannot be checked against that agent. Switch it without a profile to keep its own settings."
      : "This thread was started by another agent that is not running, so the access this update gives it cannot be checked against that agent. Send the update again with applyEffortAndPermissions set to false to apply its instruction and skill changes.";
  }
  const [supervised, supervisedAfter] = await Promise.all([
    buildComparison(dependencies, supervisor, child),
    buildComparison(dependencies, supervisor, next),
  ]);
  const asserted = (facts: DaemonAssertions): DaemonAssertions =>
    input.onlyOwnerAnswers ? { ...facts, childPromptsAnsweredBy: "owner" } : facts;
  const wasRefused = compareChildAccess(
    supervised.supervisor,
    supervised.child,
    asserted(supervised.asserted),
    supervised.options,
  );
  const nowDecided = compareChildAccess(
    supervisedAfter.supervisor,
    supervisedAfter.child,
    asserted(supervisedAfter.asserted),
    supervisedAfter.options,
  );
  if (nowDecided.kind === "allowed") return null;
  const reasons = refusalReasons(supervised, supervisedAfter, wasRefused, nowDecided);
  if (input.action === "switch") {
    return `This switch would raise the thread's access above the agent it is judged against, or cannot be checked against it (${reasons.join(", ")}).`;
  }
  return `This thread was started by another agent, and this update would raise its access above that agent's, or cannot be checked against it (${reasons.join(", ")}). You can still set its mode on the thread itself.`;
}

type Comparison = Awaited<ReturnType<typeof buildComparison>>;
type Decision = ReturnType<typeof compareChildAccess>;

/** Names why an update that is not clearly safe is refused; never empty. */
function refusalReasons(
  before: Comparison,
  after: Comparison,
  wasRefused: Decision,
  nowRefused: Decision,
): string[] {
  const reasons: string[] = [];
  if (nowRefused.kind === "refused") {
    // Scope reasons (folder, environment) count only when the update adds them.
    const already = new Set<string>(wasRefused.kind === "refused" ? wasRefused.reasons : []);
    for (const reason of nowRefused.reasons) {
      if (!already.has(reason) && !reasons.includes(reason)) reasons.push(reason);
    }
    if (
      nowRefused.reasons.some((reason) => reason.startsWith("permission:")) &&
      tierRankRose(before.child, after.child)
    ) {
      reasons.push("permission:raised");
    }
    const wasOn = ownerOnlyFeaturesOn(before.child);
    if (
      nowRefused.reasons.includes("feature:owner-only") &&
      ownerOnlyFeaturesOn(after.child).some((id) => !wasOn.includes(id))
    ) {
      reasons.push("feature:owner-only-added");
    }
  }
  if ("unmapped" in resolveChildTier(after.child, MODE_ONLY)) {
    reasons.push("mode:unmapped");
  }
  if (reasons.length === 0) reasons.push("ceiling:undecided");
  return reasons;
}

/** The mode moves to no attended class, to owner-gated writes, or stays in the class it had. */
function keepsAttendedClass(before: RequestedChildAccess, after: RequestedChildAccess): boolean {
  const now = attendedClass({ provider: after.provider, modeId: after.modeId });
  if (now === null || now === "owner-gated-writes") return true;
  return now === attendedClass({ provider: before.provider, modeId: before.modeId });
}

/**
 * True when the update can only take access away or leave it as it was: the mode is unchanged,
 * or both modes are mapped and the tier falls, or stays and adds no attended class; and every feature that changed is a
 * neutral one or is switched off.
 */
function isClearNarrowing(before: RequestedChildAccess, after: RequestedChildAccess): boolean {
  if (before.provider !== after.provider || before.modeId !== after.modeId) {
    const was = resolveChildTier(before, MODE_ONLY);
    const now = resolveChildTier(after, MODE_ONLY);
    if (!("tier" in was) || !("tier" in now)) return false;
    const fell = TIER_RANK[now.tier]! < TIER_RANK[was.tier]!;
    // Within one tier the modes differ in who answers the prompts or whether writes are asked
    // about, so a same-tier move is a narrowing only when it adds no such class.
    if (
      !fell &&
      !(TIER_RANK[now.tier] === TIER_RANK[was.tier] && keepsAttendedClass(before, after))
    ) {
      return false;
    }
  }
  const ids = new Set([
    ...Object.keys(before.featureValues ?? {}),
    ...Object.keys(after.featureValues ?? {}),
  ]);
  for (const id of ids) {
    const was = before.featureValues?.[id];
    const now = after.featureValues?.[id];
    if (isDeepStrictEqual(was, now)) continue;
    const rule = FEATURE_TABLE[id];
    if (rule === "neutral") continue;
    // Switching a known access feature off takes access away; a feature outside the access
    // table cannot be judged, so changing it is never a clear narrowing.
    if (rule !== undefined && (now === false || now === undefined || now === null)) continue;
    return false;
  }
  return true;
}

/** Ids of the owner-only features that are switched on for a thread. */
function ownerOnlyFeaturesOn(child: RequestedChildAccess): string[] {
  return Object.entries(child.featureValues ?? {})
    .filter(([id, value]) => FEATURE_TABLE[id] === "owner-only-when-true" && value !== false)
    .map(([id]) => id);
}

const TIER_RANK: Record<string, number> = { "read-only": 0, attended: 1, unattended: 2 };

/** True when the mode's own tier is higher after the update than before it. */
function tierRankRose(before: RequestedChildAccess, after: RequestedChildAccess): boolean {
  const was = resolveChildTier(before, MODE_ONLY);
  const now = resolveChildTier(after, MODE_ONLY);
  if (!("tier" in was) || !("tier" in now)) return false;
  return TIER_RANK[now.tier]! > TIER_RANK[was.tier]!;
}
