import { profileModels, type AgentProfile } from "@getpaseo/protocol/agent-profile";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { resolveProfileReference } from "@getpaseo/protocol/profile-library-migration";
import type { AgentSessionConfig } from "../agent-sdk-types.js";
import type {
  ProfileModelChoice,
  ProfileRoute,
  ProfileRouteInput,
} from "../account-order/profile-route.js";
import { profileModelsForRoute, resolveSavedProfileRoute } from "../account-order/profile-route.js";
import { ProfileLaunchError } from "./profile.js";
import { accountLabel } from "../account-order/owner-send.js";
import {
  installationProviderReference,
  localInstallationProvider,
} from "@getpaseo/protocol/installation-settings";

/** Reads the order and account facts for one profile launch (see account-order/profile-facts). */
export type ReadProfileRouteFacts = (input: {
  choices: readonly ProfileModelChoice[];
  cwd?: string;
  /** The account the owner picked for this launch; only it is read. */
  explicitAccount?: string | null;
}) => Promise<
  Pick<ProfileRouteInput, "order" | "accounts" | "nowMs"> & {
    /** Catalog labels for the profile's model ids, for the owner-facing hold text. */
    modelLabels?: Record<string, string>;
    /** The owner's time zone (IANA name), for the reset time in that text. */
    timeZone?: string;
  }
>;

/**
 * No account can run any of the profile's models now. The message is for the owner; `hold`
 * keeps the machine facts (each model's per-account reasons, the earliest reset as ISO).
 */
export class ProfileRouteHoldError extends ProfileLaunchError {
  constructor(
    profileId: string,
    message: string,
    readonly hold: Extract<ProfileRoute, { kind: "hold" }>,
  ) {
    super(profileId, message, "profile-route-hold");
    this.name = "ProfileRouteHoldError";
  }
}

/**
 * A NEW thread on a profile from the shared list starts on the first of its models, in the
 * profile's order, that an account in the owner's order can run now (model order first); a
 * single-model profile is a list of one. An account the owner picked for this thread
 * (`accountChosenByOwner`) is the only account tried. A profile that inherits its model, and
 * launches without a library profile, are unchanged. This never moves an existing thread.
 */
export async function routeNewThreadProfile(input: {
  config: { profileId?: string; provider?: string; accountChosenByOwner?: boolean };
  built: AgentSessionConfig;
  settings: MutableDaemonConfig | undefined;
  readFacts: ReadProfileRouteFacts | undefined;
}): Promise<AgentSessionConfig> {
  const { config, settings, readFacts } = input;
  // The flag describes this launch only: it never reaches the agent, its record or a replay.
  const built = withoutLaunchFlags(input.built);
  const library = (settings as { profileLibrary?: Parameters<typeof resolveProfileReference>[0] })
    ?.profileLibrary;
  if (!config.profileId || !library || !readFacts) return built;
  const profile = resolveProfileReference(library, config.profileId, settings?.providers ?? {});
  if (!profile) return built;
  const models = profileModelsForRoute(profile);
  if (!models) return built;
  const explicitAccount =
    config.accountChosenByOwner && config.provider
      ? installationProviderReference(config.provider, settings?.providers ?? {})
      : null;
  const facts = await readFacts({ choices: models.models, cwd: built.cwd, explicitAccount });
  const route = resolveSavedProfileRoute(profile, {
    ...facts,
    explicitAccount,
    currentProviderType: null,
  });
  if (route.kind === "hold") {
    const text = describeHold(profile, route, {
      account: (ref) => labelOf(settings, ref),
      model: (model) => facts.modelLabels?.[model] ?? model,
      timeZone: facts.timeZone,
      nowMs: facts.nowMs,
    });
    throw new ProfileRouteHoldError(profile.id, text, route);
  }
  return applyRoute(profile, built, route);
}

function applyRoute(
  profile: AgentProfile,
  built: AgentSessionConfig,
  route: Extract<ProfileRoute, { kind: "run" }>,
): AgentSessionConfig {
  const entry = profileModels(profile).find(
    (candidate) =>
      candidate.model === route.model &&
      (!candidate.provider ||
        candidate.provider === route.providerId ||
        candidate.provider === route.providerType),
  );
  const next: AgentSessionConfig = { ...built, provider: route.providerId, model: route.model };
  // The chosen model's own permissions and speed; its provider's defaults when it names none.
  delete next.modeId;
  delete next.thinkingOptionId;
  delete next.featureValues;
  return {
    ...next,
    ...(entry?.modeId ? { modeId: entry.modeId } : {}),
    ...(entry?.thinkingOptionId ? { thinkingOptionId: entry.thinkingOptionId } : {}),
    ...(entry?.featureValues ? { featureValues: entry.featureValues } : {}),
  };
}

/** Each reason as the owner reads it, for one account and for several. */
const REASONS: Record<string, readonly [string, string]> = {
  "not-ready": ["isn't ready", "aren't ready"],
  "may-substitute": ["may serve a different model", "may serve a different model"],
  "needs-explicit-choice": ["needs you to choose it", "need you to choose them"],
  unmeasured: ["has no usage reading", "have no usage readings"],
  low: ["is nearly out", "are nearly out"],
  out: ["is out", "are out"],
};

export interface HoldLabels {
  account?: (account: string) => string;
  model?: (model: string) => string;
  timeZone?: string;
  nowMs?: number;
}

/**
 * A reason the owner can read, e.g. "No account can run Planner right now. Opus: Work and Home
 * are out. Sonnet: Work is out. Earliest reset: 7:00 pm."
 */
export function describeHold(
  profile: AgentProfile,
  route: Extract<ProfileRoute, { kind: "hold" }>,
  labels: HoldLabels = {},
): string {
  const account = labels.account ?? ((ref: string) => ref);
  const model = labels.model ?? ((id: string) => id);
  if (route.reason === "needs-model") return `${profile.name} names no model to start with.`;
  if (route.reason === "no-models") return `${profile.name} has no models.`;
  if (route.reason === "unknown-account")
    return `No account in your order can run ${profile.name}.`;
  const lines = route.models.map((outcome) => {
    if (!outcome.offered) return `${model(outcome.model)}: no account offers it.`;
    const byReason = new Map<string, string[]>();
    for (const { account: ref, reason } of outcome.accounts) {
      byReason.set(reason, [...(byReason.get(reason) ?? []), account(ref)]);
    }
    const parts = [...byReason].map(([reason, names]) => {
      const [one, many] = REASONS[reason] ?? [reason, reason];
      return `${joinNames(names)} ${names.length === 1 ? one : many}`;
    });
    return `${model(outcome.model)}: ${parts.join("; ")}.`;
  });
  const reset = route.earliestResetAt
    ? ` Earliest reset: ${resetTime(route.earliestResetAt, labels.timeZone, labels.nowMs)}.`
    : "";
  return `No account can run ${profile.name} right now. ${lines.join(" ")}${reset}`;
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** "7:00 pm" today, "Fri 7:00 pm" on another day, in the owner's time zone. */
function resetTime(iso: string, timeZone: string | undefined, nowMs = Date.now()): string {
  const at = new Date(iso);
  const zone = timeZone || undefined;
  const day = (date: Date) =>
    new Intl.DateTimeFormat("en-US", { timeZone: zone, dateStyle: "short" }).format(date);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
  })
    .format(at)
    // Node separates the period with a narrow no-break space; the owner reads "7:00 pm".
    .replace(/\s(AM|PM)$/u, (_match, period: string) => ` ${period.toLowerCase()}`);
  if (day(at) === day(new Date(nowMs))) return time;
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short" }).format(at);
  return `${weekday} ${time}`;
}

/** The account's own label from settings, as the mover names accounts to the owner. */
function labelOf(settings: MutableDaemonConfig | undefined, ref: string): string {
  if (!settings) return ref;
  const providerId = localInstallationProvider(ref, settings.providers ?? {});
  return providerId ? accountLabel(settings, providerId) : ref;
}

/** Removes per-launch flags a spread would otherwise carry into the agent's config. */
function withoutLaunchFlags(config: AgentSessionConfig): AgentSessionConfig {
  if (!("accountChosenByOwner" in config)) return config;
  const next = { ...config } as AgentSessionConfig & { accountChosenByOwner?: boolean };
  delete next.accountChosenByOwner;
  return next;
}
