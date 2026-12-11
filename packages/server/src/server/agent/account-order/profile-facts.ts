import { homedir } from "node:os";
import {
  installationProviderReference,
  localInstallationProvider,
} from "@getpaseo/protocol/installation-settings";
import type { MutableDaemonConfig, ProviderUsage } from "@getpaseo/protocol/messages";
import { safeProviderType } from "../../system-project/launch-selection.js";
import { usageForLaunchModel } from "../account-pool/model-windows.js";
import type { ProviderSnapshotEntry } from "../agent-sdk-types.js";
import { destinationStop, offersModel, type AccountOrderTurnOptions } from "./owner-send.js";
import type {
  OfferedModel,
  ProfileAccountFacts,
  ProfileModelChoice,
  ProfileRouteInput,
} from "./profile-route.js";

/**
 * The facts the profile resolver judges, per account and per model the profile names. Built
 * here, separately from the account-order mover's rows (readOrderRows), so the mover's
 * Claude-only, direct-sign-in rule stays exactly as it is: a profile only decides where a NEW
 * thread starts or which model a launch uses; it never moves an existing thread.
 */

/** How a non-Claude, non-gateway account (Codex first) may be used by a profile launch. */
export type OtherPayerPolicy =
  /** Same as today's direct launch: ready, offers the model, and the quota gate lets it run. */
  | "quota-gate"
  /** The same, and only while the account's reading shows no credits balance to spend. */
  | "no-credits"
  /** Only when the profile entry names that account. */
  | "pinned-only";

// KNOWN-LIMITATION(profile-codex-payer): "quota-gate" (same as today's direct Codex launch) is
// the default that applied on 10 Dec at 4:15 pm Pacific because the owner's question went
// unanswered; accepted because it keeps today's behaviour; to close: the question stays open and
// the owner may still choose "no-credits" (only while the account holds no credits balance) or
// "pinned-only" (only when the profile names the account): change this one value, which the test
// table in profile-facts.test.ts already covers for all three.
export const PROFILE_OTHER_PAYER_POLICY: OtherPayerPolicy = "quota-gate";

export interface PayerInput {
  readonly providerType: string;
  /** A model gateway account: paid per use. */
  readonly gateway: boolean;
  /** The profile entry names this exact account. */
  readonly pinned: boolean;
  readonly reading: ProviderUsage | undefined;
  readonly policy: OtherPayerPolicy;
}

export interface PayerDecision {
  /** May the resolver pick this account without the owner choosing it now. */
  readonly automatic: boolean;
  /** The profile's own naming of the account counts as the owner's explicit choice. */
  readonly pinnedByProfile: boolean;
}

/**
 * The one place that decides whether a profile launch may use an account without the owner
 * picking it now. Claude: as the mover's facts say today (a measured Pro or Max subscription
 * with extra usage off is automatic; anything else needs a choice). Gateways: only when the
 * profile names that gateway (never as "an account that offers this model"). Others: the policy.
 */
export function profileLaunchPayer(input: PayerInput): PayerDecision {
  if (input.gateway) return { automatic: false, pinnedByProfile: input.pinned };
  if (input.providerType === "claude") {
    return { automatic: claudeMeasuredSubscription(input.reading), pinnedByProfile: false };
  }
  switch (input.policy) {
    case "quota-gate":
      return { automatic: true, pinnedByProfile: false };
    case "no-credits":
      return { automatic: !hasCreditsBalance(input.reading), pinnedByProfile: false };
    case "pinned-only":
      return { automatic: false, pinnedByProfile: input.pinned };
  }
}

/**
 * A copy of the mover's own subscription test (owner-send.ts isMeasuredSubscription), which stays
 * private to the mover by decision; profile-facts.test.ts pins the readings it accepts.
 */
export function claudeMeasuredSubscription(reading: ProviderUsage | undefined): boolean {
  return (
    reading?.status === "available" &&
    /^(?:Pro|Max)(?: |$)/.test(reading.planLabel ?? "") &&
    reading.details?.some(({ id, value }) => id === "extra_usage" && value === "Disabled") === true
  );
}

function hasCreditsBalance(reading: ProviderUsage | undefined): boolean {
  return (reading?.balances ?? []).some(
    ({ id, remaining }) => id === "credits" && (remaining ?? 0) > 0,
  );
}

function isGatewayAccount(providerId: string, settings: MutableDaemonConfig): boolean {
  const override = settings.providers?.[providerId] as { gateway?: unknown } | undefined;
  return override?.gateway !== undefined || providerId.startsWith("gateway-account-");
}

export interface ProfileFactsInput {
  readonly options: AccountOrderTurnOptions;
  /** The models the profile allows, in its order. */
  readonly choices: readonly ProfileModelChoice[];
  readonly cwd?: string;
  readonly policy?: OtherPayerPolicy;
  /** The account the owner picked for this launch; then only it is read. */
  readonly explicitAccount?: string | null;
}

/** Reads the order and every account's facts for one profile launch. */
export async function readProfileRouteFacts(
  input: ProfileFactsInput,
): Promise<
  Pick<ProfileRouteInput, "order" | "accounts" | "nowMs"> & { modelLabels: Record<string, string> }
> {
  const { options } = input;
  const reading = await options.store.read();
  const order = reading.kind === "stored" ? reading.order : null;
  const settings = options.getSettings();
  const nowMs = (options.now ?? Date.now)();
  const providers = await options.readProviders(input.cwd ?? homedir());
  const usage = options.readUsage();
  const overrides = settings.providers ?? {};
  let references: string[];
  if (input.explicitAccount) references = [input.explicitAccount];
  else if (order?.enabled) references = order.rows.map(({ account }) => account);
  else
    references = providers.map(({ provider }) =>
      installationProviderReference(provider, overrides),
    );
  const accounts = await Promise.all(
    references.map((ref) =>
      accountFacts({
        ref,
        providerId: localInstallationProvider(ref, overrides),
        providers,
        settings,
        usage: usage?.providers ?? [],
        choices: input.choices,
        policy: input.policy ?? PROFILE_OTHER_PAYER_POLICY,
        options,
      }),
    ),
  );
  const wanted = new Set(input.choices.map((choice) => choice.model));
  const modelLabels: Record<string, string> = {};
  for (const provider of providers) {
    for (const model of provider.models ?? []) {
      if (wanted.has(model.id) && !modelLabels[model.id]) modelLabels[model.id] = model.label;
    }
  }
  return {
    order,
    accounts: accounts.flatMap((account) => (account ? [account] : [])),
    nowMs,
    modelLabels,
  };
}

async function accountFacts(input: {
  ref: string;
  providerId: string | null;
  providers: readonly ProviderSnapshotEntry[];
  settings: MutableDaemonConfig;
  usage: readonly ProviderUsage[];
  choices: readonly ProfileModelChoice[];
  policy: OtherPayerPolicy;
  options: AccountOrderTurnOptions;
}): Promise<ProfileAccountFacts | null> {
  const { providerId, settings } = input;
  const provider = input.providers.find((entry) => entry.provider === providerId);
  if (!providerId || !provider) return null;
  const providerType = safeProviderType(providerId, settings);
  const reading = input.usage.find((entry) => entry.providerId === providerId);
  const ready =
    provider.enabled &&
    provider.status === "ready" &&
    !reading?.authRecovery &&
    reading?.credentialsMissing !== true;
  const gateway = isGatewayAccount(providerId, settings);
  const payer = profileLaunchPayer({
    providerType,
    gateway,
    pinned: input.choices.some((choice) => choice.provider === providerId),
    reading,
    policy: input.policy,
  });
  const route = payer.automatic ? "subscription" : "manual";
  const wanted = [...new Set(input.choices.map((choice) => choice.model))];
  const models: OfferedModel[] = [];
  for (const model of wanted) {
    if (!offersModel(provider, model)) continue;
    models.push({
      model,
      // A gateway may serve another model under the same name unless the profile pinned it.
      guaranteed: !gateway || payer.pinnedByProfile,
      usage:
        reading?.status === "available" && reading.fetchedAt
          ? {
              fetchedAt: reading.fetchedAt,
              windows: usageForLaunchModel(reading, providerType, model).windows,
            }
          : null,
      stop: await destinationStop(
        input.options.switchDependencies.agentManager,
        providerId,
        model,
        ready && route === "subscription",
      ),
    });
  }
  return {
    ref: input.ref,
    providerId,
    providerType,
    ready,
    route,
    models,
    pinnedByProfile: payer.pinnedByProfile,
  };
}
