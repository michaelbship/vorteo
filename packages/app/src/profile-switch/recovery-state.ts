import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { AgentProfile, MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { AGENT_PROVIDER_DEFINITIONS } from "@getpaseo/protocol/provider-manifest";
import { canonicalProfileId, resolveProviderType } from "@getpaseo/protocol/provider-preferences";
import { buildProviderSettingsRoute, buildSettingsSectionRoute } from "@/utils/host-routes";

interface RecoveryInput {
  provider?: string;
  profile?: { id: string; name: string } | null;
  model?: string | null;
  errorMessage?: string | null;
  lastError?: string | null;
  daemonConfig?: MutableDaemonConfig | null;
  providerEntries?: readonly ProviderSnapshotEntry[] | null;
  isLoadingProviders: boolean;
  profiles?: readonly AgentProfile[] | null;
  availableProviders: readonly string[];
}

type RecoveryReason = "loading" | "disabled" | "not_ready" | "unconfigured";
type ProviderConfig = MutableDaemonConfig["providers"];

interface RecoveryCatalog {
  entries: readonly ProviderSnapshotEntry[];
  providers: ProviderConfig;
}

function providerFromRecoveryError(message: string | null | undefined): string | undefined {
  return message
    ?.match(
      /references unavailable provider\s+['"]?([\w.-]+)|\bprovider\s+['"]?([\w.-]+)['"]?\s+is (?:disabled|not available)\b/i,
    )
    ?.slice(1)
    .find(Boolean);
}

function diagnosticDetail(message: string | null | undefined): string | null {
  if (!message) return null;
  const line = message.trim().split(/\r?\n/u)[0];
  if (!line) return null;
  return line.length > 240 ? `${line.slice(0, 239).trimEnd()}…` : line;
}

function familyFor(catalog: RecoveryCatalog, id: string | undefined): string | null {
  if (
    !id ||
    (!catalog.providers[id] &&
      !catalog.entries.some((entry) => entry.provider === id) &&
      !AGENT_PROVIDER_DEFINITIONS.some((definition) => definition.id === id))
  )
    return null;
  try {
    return resolveProviderType(id, catalog.providers);
  } catch {
    return null;
  }
}

function labelFor(catalog: RecoveryCatalog, id: string | undefined): string | null {
  if (!id) return null;
  const entryLabel = catalog.entries.find((entry) => entry.provider === id)?.label?.trim();
  if (entryLabel && entryLabel !== id) return entryLabel;
  const configuredLabel = catalog.providers[id]?.label;
  return typeof configuredLabel === "string" ? configuredLabel.trim() || null : null;
}

function recoveryReason(
  input: RecoveryInput,
  catalog: RecoveryCatalog,
  provider: string | undefined,
  entry: ProviderSnapshotEntry | undefined,
): RecoveryReason {
  const configured = provider ? catalog.providers[provider] : undefined;
  if (configured?.removed === true) return "unconfigured";
  if (input.isLoadingProviders && catalog.entries.length === 0) return "loading";
  if (entry?.enabled === false || configured?.enabled === false) return "disabled";
  if (entry && entry.status !== "ready") return "not_ready";
  return entry || configured ? "loading" : "unconfigured";
}

function previousSummary(input: RecoveryInput, entry: ProviderSnapshotEntry | undefined) {
  const modelLabel = entry?.models?.find((model) => model.id === input.model)?.label;
  return (
    [input.profile?.name.trim(), modelLabel ?? input.model?.trim()].filter(Boolean).join(" · ") ||
    null
  );
}

function recoveryDetail(
  reason: RecoveryReason,
  entry: ProviderSnapshotEntry | undefined,
  threadError: RecoveryInput["errorMessage"],
  provider: string | undefined,
) {
  if (reason === "loading" || reason === "disabled") return null;
  const catalogDetail = diagnosticDetail(entry?.error);
  if (catalogDetail) return catalogDetail;
  const reportedProvider = providerFromRecoveryError(threadError);
  if (!reportedProvider || reportedProvider !== provider) return null;
  return diagnosticDetail(threadError?.split(/:\s+/u).slice(1).join(": "));
}

function findCompatibleProfile(
  input: RecoveryInput,
  providers: ProviderConfig,
  targetProvider: string,
  family: string,
) {
  const preferences = input.daemonConfig?.sharedProviderPreferences;
  function canonicalId(id: string): string {
    try {
      return preferences ? canonicalProfileId(id, preferences, providers) : id;
    } catch {
      return id;
    }
  }
  const profiles =
    input.profiles?.filter(
      (candidate) =>
        candidate.provider === targetProvider ||
        (candidate.id.startsWith("shared-profile/") && candidate.provider === family),
    ) ?? [];
  const savedId = input.profile?.id;
  if (savedId) {
    const canonical = canonicalId(savedId);
    const saved =
      profiles.find((candidate) => canonicalId(candidate.id) === canonical) ??
      profiles.find(
        (candidate) => candidate.id === savedId || candidate.legacyIds?.includes(savedId),
      );
    if (saved) return saved;
  }
  return profiles.find((candidate) => candidate.isDefault);
}

function recommendSwitch(
  input: RecoveryInput,
  catalog: RecoveryCatalog,
  provider: string | undefined,
  family: string | null,
) {
  if (!family) return null;
  const peers = input.availableProviders.filter(
    (id) =>
      id !== provider &&
      familyFor(catalog, id) === family &&
      catalog.providers[id]?.enabled !== false &&
      catalog.providers[id]?.removed !== true &&
      catalog.entries.find((entry) => entry.provider === id)?.enabled !== false,
  );
  const preferred = input.daemonConfig?.sharedProviderPreferences?.defaultProvider;
  const targetProvider = preferred && peers.includes(preferred) ? preferred : peers[0];
  if (!targetProvider) return null;
  const profile = findCompatibleProfile(input, catalog.providers, targetProvider, family);
  if (!profile) return null;
  const familyLabel = AGENT_PROVIDER_DEFINITIONS.find(
    (definition) => definition.id === family,
  )?.label;
  return {
    profileId: profile.id,
    profileName: profile.name,
    targetProvider,
    targetAccountLabel: labelFor(catalog, targetProvider) ?? familyLabel ?? family,
  };
}

export function resolveProviderRecoveryState(input: RecoveryInput) {
  const catalog: RecoveryCatalog = {
    entries: input.providerEntries ?? [],
    providers: input.daemonConfig?.providers ?? {},
  };
  const threadError = input.errorMessage ?? input.lastError;
  const provider = input.provider ?? providerFromRecoveryError(threadError);
  const entry = catalog.entries.find((item) => item.provider === provider);
  const providerFamily = familyFor(catalog, provider);
  const familyLabel = AGENT_PROVIDER_DEFINITIONS.find((item) => item.id === providerFamily)?.label;
  const reason = recoveryReason(input, catalog, provider, entry);
  const hasAnyReadyAccount = input.availableProviders.length > 0;
  const isCatalogSettling =
    input.isLoadingProviders ||
    (reason === "loading" && entry?.status === "ready") ||
    catalog.entries.some((item) => item.enabled && item.status === "loading");
  const diagnosis: RecoveryReason | "noAccounts" =
    !hasAnyReadyAccount && !isCatalogSettling ? "noAccounts" : reason;

  return {
    reason,
    diagnosis,
    accountLabel: labelFor(catalog, provider) ?? familyLabel ?? null,
    providerFamily,
    detail: recoveryDetail(reason, entry, threadError, provider),
    previousSummary: previousSummary(input, entry),
    hasAnyReadyAccount,
    isCatalogSettling,
    recommendedSwitch: recommendSwitch(input, catalog, provider, providerFamily),
    canOpenAccountSettings: reason === "disabled" || reason === "not_ready" || !hasAnyReadyAccount,
    settingsRoute: providerFamily
      ? buildProviderSettingsRoute(providerFamily)
      : buildSettingsSectionRoute("accounts"),
  };
}

const PROVIDER_UNAVAILABLE_ERROR =
  /references unavailable provider|provider .* (?:is disabled|is not available)/i;

/** A thread failed to load because its account is turned off or not ready. */
export function isProviderUnavailableError(message: string): boolean {
  return PROVIDER_UNAVAILABLE_ERROR.test(message);
}

/**
 * Which recovery a failed load offers: the account card for an unavailable account, the profile
 * picker for any other error the Host can recover from, or none.
 */
export function loadErrorRecovery(input: {
  message: string;
  canRecover: boolean;
  agentId?: string;
}): "account" | "profile" | "none" {
  if (!input.canRecover || !input.agentId) return "none";
  return isProviderUnavailableError(input.message) ? "account" : "profile";
}
