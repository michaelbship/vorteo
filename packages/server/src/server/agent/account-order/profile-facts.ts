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
import type { ProviderUsageListResult } from "../../../services/quota-fetcher/service.js";
import type {
  AccountPayer,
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
  /** Same as today's direct launch: ready, offers the model, and not known to be out. */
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
  /** Who pays when this account runs; accountVerdict (profile-route.ts) judges the rest. */
  readonly payer: AccountPayer;
  /** The profile's own naming of the account counts as the owner's explicit choice. */
  readonly pinnedByProfile: boolean;
}

/**
 * The one place that classifies who pays for an account in a profile launch. Claude: a measured
 * Pro or Max plan with extra usage off is `plan`; any other Claude sign-in is `metered` (extra
 * usage on, an API key, or no reading yet). Gateways are `pay-per-use`. Others: the policy.
 */
export function profileLaunchPayer(input: PayerInput): PayerDecision {
  if (input.gateway) return { payer: "pay-per-use", pinnedByProfile: input.pinned };
  if (input.providerType === "claude") {
    // KNOWN-LIMITATION(profile-claude-api-key-metered): an API-key Claude sign-in is judged like
    // a subscription with extra usage on (eligible while its plan shows room or is unknown); the
    // mover's facts (isDirectClaudeBinding, claudeSignInMode) do not tell an API key from a
    // setup-token subscription, and a reading's missing plan label could also be a Team plan or
    // a failed read; accepted because an install whose only Claude account is an API key must
    // keep launching, as it does today; to close: record the sign-in kind on the account and
    // treat an API key as pay-per-use.
    return {
      payer: claudeMeasuredSubscription(input.reading) ? "plan" : "metered",
      pinnedByProfile: false,
    };
  }
  switch (input.policy) {
    case "quota-gate":
      return { payer: "plan", pinnedByProfile: false };
    case "no-credits":
      return {
        payer: hasCreditsBalance(input.reading) ? "named-only" : "plan",
        pinnedByProfile: input.pinned,
      };
    case "pinned-only":
      return { payer: "named-only", pinnedByProfile: input.pinned };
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
  /**
   * One bounded fresh usage read, used only when the cached reading is missing or stale (as in
   * the first minutes after a restart). It answers null when it could not read in time.
   */
  readonly readFreshUsage?: () => Promise<ProviderUsageListResult | null>;
}

/** How long a profile launch waits for a fresh usage reading before it goes on without one. */
export const PROFILE_FRESH_USAGE_TIMEOUT_MS = 3_000;

/**
 * Races a usage read against a timer: the reading, or null on a timeout or a failure. Never
 * hangs. A burst of launches shares one read when `read` shares its in-flight request
 * (ProviderUsageService.listUsage does).
 */
export async function boundedFreshUsage(
  read: () => Promise<ProviderUsageListResult>,
  timeoutMs: number,
): Promise<ProviderUsageListResult | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([read().catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Reads the order and every account's facts for one profile launch. */
export async function readProfileRouteFacts(input: ProfileFactsInput): Promise<
  Pick<ProfileRouteInput, "order" | "accounts" | "nowMs" | "subscriptionModels"> & {
    modelLabels: Record<string, string>;
  }
> {
  const { options } = input;
  const reading = await options.store.read();
  const order = reading.kind === "stored" ? reading.order : null;
  const settings = options.getSettings();
  const nowMs = (options.now ?? Date.now)();
  const providers = await options.readProviders(input.cwd ?? homedir());
  const usage = options.readUsage() ?? (await input.readFreshUsage?.().catch(() => null)) ?? null;
  const overrides = settings.providers ?? {};
  let references: string[];
  if (input.explicitAccount) references = [input.explicitAccount];
  // The owner's rows always set where a new thread starts; "Move in order" (`enabled`) governs
  // only automatic moves of running threads.
  else if (order) references = order.rows.map(({ account }) => account);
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
  const subscriptionModels = [...wanted].filter((model) =>
    providers.some((provider) =>
      offeredBySubscription(provider, model, settings, usage?.providers ?? [], input),
    ),
  );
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
    subscriptionModels,
  };
}

/**
 * A ready account on this Host, in the order or not, that offers the model and is paid by a
 * subscription (`plan` or `metered`); the test for using an unnamed gateway, as the app's
 * first-thread rule (new-thread-start.ts) skips a gateway unless nothing else can launch.
 */
function offeredBySubscription(
  provider: ProviderSnapshotEntry,
  model: string,
  settings: MutableDaemonConfig,
  usage: readonly ProviderUsage[],
  input: ProfileFactsInput,
): boolean {
  const providerId = provider.provider;
  const reading = usage.find((entry) => entry.providerId === providerId);
  if (!isReady(provider, reading) || !offersModel(provider, model)) return false;
  const { payer } = profileLaunchPayer({
    providerType: safeProviderType(providerId, settings),
    gateway: isGatewayAccount(providerId, settings),
    pinned: false,
    reading,
    policy: input.policy ?? PROFILE_OTHER_PAYER_POLICY,
  });
  return payer === "plan" || payer === "metered";
}

function isReady(provider: ProviderSnapshotEntry, reading: ProviderUsage | undefined): boolean {
  return (
    provider.enabled &&
    provider.status === "ready" &&
    !reading?.authRecovery &&
    reading?.credentialsMissing !== true
  );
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
  const ready = isReady(provider, reading);
  const gateway = isGatewayAccount(providerId, settings);
  const payer = profileLaunchPayer({
    providerType,
    gateway,
    pinned: input.choices.some((choice) => choice.provider === providerId),
    reading,
    policy: input.policy,
  });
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
        // A known stop is a skip for every payer (accountVerdict), so it is read for each.
        ready,
      ),
    });
  }
  return {
    ref: input.ref,
    providerId,
    providerType,
    ready,
    payer: payer.payer,
    models,
    pinnedByProfile: payer.pinnedByProfile,
  };
}
