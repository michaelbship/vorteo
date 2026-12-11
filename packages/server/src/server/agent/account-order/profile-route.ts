import type { AccountOrder } from "@getpaseo/protocol/account-order";
import {
  profileModels,
  profileModelSelection,
  type AgentProfile,
} from "@getpaseo/protocol/agent-profile";
import { capacityOf, type RowFacts } from "./walk.js";

/**
 * Chooses the account and model for a profile's turn. Model order comes first (owner decision,
 * 9 December 2026): for each model the profile allows, in the profile's order, walk the accounts
 * in the owner's order and take the first that offers exactly that model and can use it now.
 * Only when no account can run a model does the next model get a turn. A profile with one model
 * is therefore exact: it runs that model or holds.
 *
 * Eligibility reuses the account-order selector's facts: ready, exact model, a subscription
 * route, and fresh measured capacity above the 1% rule. A route that is paid, of unknown billing,
 * unmetered or may substitute another model is never chosen automatically; it needs the owner's
 * explicit choice of that account. The caller owns launch, switching and any context handoff.
 */

export interface OfferedModel {
  readonly model: string;
  /** False for a gateway alias that may silently serve a different model. */
  readonly guaranteed: boolean;
  /** Freshness is checked here. Windows must already be scoped to this model. */
  readonly usage: RowFacts["usage"];
  /** An active recorded stop or hold scoped to this model. */
  readonly stop: RowFacts["stop"];
}

export interface ProfileAccountFacts {
  readonly ref: string;
  readonly providerId: string;
  readonly providerType: string;
  /** Enabled, signed in, ready and available in this environment. */
  readonly ready: boolean;
  /** Unknown billing and paid routes require an explicit choice. */
  readonly route: RowFacts["route"];
  /** The models this account's catalog actually offers. */
  readonly models: readonly OfferedModel[];
  /**
   * The profile itself names this account, which counts as the owner's explicit choice of it
   * (for example a model gateway, never chosen otherwise). Set only by the facts reader.
   */
  readonly pinnedByProfile?: boolean;
}

export interface ProfileModelChoice {
  readonly model: string;
  /** A provider type or local account id that must serve this entry; absent allows any. */
  readonly provider?: string;
}

/**
 * The part of a profile the resolver reads. Local on purpose: the profile schema change (an
 * ordered models list in one installation-wide profile list) is owned by the migration branch,
 * and this maps from it once it lands.
 */
export interface ProfileModels {
  /** A single profile is exact: only its first entry is used. */
  readonly kind: "single" | "multi";
  /** Allowed models in the profile's order. */
  readonly models: readonly ProfileModelChoice[];
}

export interface ProfileRouteInput {
  /** The owner's account order. When absent or switched off, `accounts` is taken in its given order. */
  readonly order: AccountOrder | null;
  readonly accounts: readonly ProfileAccountFacts[];
  readonly profile: ProfileModels;
  /** An account the owner picked for this turn; only that account is then considered. */
  readonly explicitAccount: string | null;
  /** The provider type the thread runs on now; null for a new thread. */
  readonly currentProviderType: string | null;
  readonly nowMs: number;
}

export type AccountRejection =
  | "not-ready"
  | "may-substitute"
  | "needs-explicit-choice"
  | "unmeasured"
  | "low"
  | "out";

export interface ModelOutcome {
  readonly model: string;
  /** False when no considered account offers this model; it is skipped. */
  readonly offered: boolean;
  readonly accounts: readonly { readonly account: string; readonly reason: AccountRejection }[];
}

type HoldReason = "needs-model" | "no-models" | "unknown-account" | "no-route";

export type ProfileRoute =
  | {
      readonly kind: "run";
      readonly account: string;
      readonly providerId: string;
      readonly providerType: string;
      readonly model: string;
      /** True when the owner's explicit account choice admitted this route. */
      readonly explicit: boolean;
      /** False when an explicitly chosen alias may serve a different model. */
      readonly modelGuaranteed: boolean;
      /** The thread changes provider type, so the caller needs a context handoff. */
      readonly crossesProvider: boolean;
      /** Earlier models in the profile that no account could run, and why. */
      readonly passedOver: readonly ModelOutcome[];
    }
  | {
      readonly kind: "hold";
      /** `needs-model`: the profile inherits its model, so the caller must name one. */
      readonly reason: HoldReason;
      readonly models: readonly ModelOutcome[];
      /** The earliest known reset among accounts that were only out of capacity. */
      readonly earliestResetAt: string | null;
    };

export function resolveProfileRoute(input: ProfileRouteInput): ProfileRoute {
  const models = allowedModels(input.profile);
  if (models.length === 0) return hold("no-models", [], null);
  const explicit = input.explicitAccount !== null;
  const candidates = explicit
    ? input.accounts.filter(({ ref }) => ref === input.explicitAccount)
    : orderedAccounts(input.order, input.accounts);
  if (candidates.length === 0) return hold("unknown-account", [], null);

  const passedOver: ModelOutcome[] = [];
  let earliestReset = Infinity;
  for (const { model, provider } of models) {
    const rejected: { account: string; reason: AccountRejection }[] = [];
    for (const account of candidates) {
      if (!servesProvider(account, provider)) continue;
      const offer = account.models.find((offered) => offered.model === model);
      if (!offer) continue;
      const check = checkRoute(
        account,
        offer,
        explicit || account.pinnedByProfile === true,
        input.nowMs,
      );
      if (check.reason === null) {
        return {
          kind: "run",
          account: account.ref,
          providerId: account.providerId,
          providerType: account.providerType,
          model,
          explicit,
          modelGuaranteed: offer.guaranteed,
          crossesProvider: crossesProvider(input.currentProviderType, account.providerType),
          passedOver,
        };
      }
      earliestReset = Math.min(earliestReset, check.resetAtMs ?? Infinity);
      rejected.push({ account: account.ref, reason: check.reason });
    }
    passedOver.push({ model, offered: rejected.length > 0, accounts: rejected });
  }
  return hold("no-route", passedOver, isoTime(earliestReset));
}

function allowedModels(profile: ProfileModels): readonly ProfileModelChoice[] {
  const seen = new Set<string>();
  const models = profile.models.filter(({ model, provider }) => {
    const key = `${provider ?? ""}\u0000${model}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return profile.kind === "single" ? models.slice(0, 1) : models;
}

function servesProvider(account: ProfileAccountFacts, provider: string | undefined): boolean {
  return (
    provider === undefined || provider === account.providerType || provider === account.providerId
  );
}

/**
 * Maps a saved profile to the resolver's input. An `inherit` profile names no model; it
 * returns null so the caller supplies one (the account's current model) or holds with
 * `needs-model`. Entries of an ordered profile that name no model are left out.
 */
export function profileModelsForRoute(profile: AgentProfile): ProfileModels | null {
  const selection = profileModelSelection(profile);
  if (selection === "inherit") return null;
  const models = profileModels(profile).flatMap(({ model, provider }) => {
    const name = model?.trim();
    return name ? [{ model: name, provider }] : [];
  });
  return { kind: selection === "exact" ? "single" : "multi", models };
}

/** Resolves a saved profile; an inheriting profile holds until the caller names a model. */
export function resolveSavedProfileRoute(
  profile: AgentProfile,
  input: Omit<ProfileRouteInput, "profile">,
): ProfileRoute {
  const models = profileModelsForRoute(profile);
  if (models === null) return hold("needs-model", [], null);
  return resolveProfileRoute({ ...input, profile: models });
}

/** Accounts in the owner's order. An enabled order leaves out every account it does not list. */
function orderedAccounts(
  order: AccountOrder | null,
  accounts: readonly ProfileAccountFacts[],
): readonly ProfileAccountFacts[] {
  if (!order?.enabled) return accounts;
  const byRef = new Map(accounts.map((account) => [account.ref, account]));
  return order.rows.flatMap(({ account }) => byRef.get(account) ?? []);
}

interface RouteCheck {
  readonly reason: AccountRejection | null;
  readonly resetAtMs: number | null;
}

function checkRoute(
  account: ProfileAccountFacts,
  offer: OfferedModel,
  explicit: boolean,
  nowMs: number,
): RouteCheck {
  const pass: RouteCheck = { reason: null, resetAtMs: null };
  if (!account.ready) return { reason: "not-ready", resetAtMs: null };
  if (!explicit && !offer.guaranteed) return { reason: "may-substitute", resetAtMs: null };
  if (!explicit && account.route !== "subscription")
    return { reason: "needs-explicit-choice", resetAtMs: null };

  const capacity = capacityOf(rowFacts(account, offer), nowMs);
  if (capacity.kind === "room") return pass;
  if (capacity.kind === "unmeasured")
    return explicit ? pass : { reason: "unmeasured", resetAtMs: null };
  return { reason: capacity.exhausted ? "out" : "low", resetAtMs: capacity.resetAtMs };
}

function rowFacts(account: ProfileAccountFacts, offer: OfferedModel): RowFacts {
  return {
    ref: account.ref,
    providerId: account.providerId,
    providerType: account.providerType,
    ready: account.ready,
    exactModel: offer.guaranteed ? offer.model : null,
    route: account.route,
    usage: offer.usage,
    stop: offer.stop,
  };
}

function crossesProvider(current: string | null, next: string): boolean {
  return current !== null && current !== next;
}

function hold(
  reason: HoldReason,
  models: readonly ModelOutcome[],
  earliestResetAt: string | null,
): ProfileRoute {
  return { kind: "hold", reason, models, earliestResetAt };
}

function isoTime(timestamp: number): string | null {
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}
