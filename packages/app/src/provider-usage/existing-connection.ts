import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import type { ProviderAccountMetadata } from "@getpaseo/protocol/provider-login";
import { groupInstallationProviders } from "@/screens/settings/shared-providers-model";
import type { ProviderUsage } from "./types";

export type AccountProvider = "claude" | "codex";

/** A provider connection that already exists before the owner adds another. */
export interface ExistingConnection {
  providerId: string;
  name: string;
  /** The CLI's own default sign-in, not an account added through Vorteo. */
  isDefault: boolean;
  /** Created through Vorteo's account setup, so installation sign-in can share it. */
  setup: boolean;
  enabled: boolean;
  /** The provider reports usage for it, so its sign-in works. */
  signedIn: boolean;
  /** Plan label from the usage reading, for example "pro" or "Max 20x". */
  plan: string | null;
}

export const ACCOUNT_PROVIDER_LABELS: Record<AccountProvider, string> = {
  claude: "Claude",
  codex: "Codex",
};

export function accountProviderLabel(provider: string, providerLabel?: string): string {
  if (provider === "claude" || provider === "codex") return ACCOUNT_PROVIDER_LABELS[provider];
  return providerLabel?.trim() || provider;
}

/** Reads optional `accounts` metadata from a provider snapshot entry. */
export function snapshotAccounts(
  entry: ProviderSnapshotEntry | undefined,
): ProviderAccountMetadata | undefined {
  return entry?.accounts;
}

interface ConnectionInput {
  provider: string;
  providerLabel?: string;
  /** Shared settings definitions; undefined outside an installation. */
  definitions: readonly InstallationProvider[] | undefined;
  /** The environment whose bindings, usage and catalog are read: the Host in an installation. */
  serverId: string;
  usage: readonly ProviderUsage[] | undefined;
  /** Provider catalog entries on that environment; a ready entry means its CLI was found. */
  entries: readonly { provider: string; status: string; label?: string }[] | undefined;
}

/**
 * Connections the owner already has for one provider. Accounts added through Vorteo always
 * count. A default CLI connection counts once it is signed in or its CLI was detected, so an
 * Add account flow can say so before it creates a second account.
 */
export function existingConnections(input: ConnectionInput): ExistingConnection[] {
  const candidates = input.definitions
    ? definitionCandidates(input.provider, input.providerLabel, input.definitions, input.serverId)
    : catalogCandidates(input.provider, input.providerLabel, input.entries);
  const connections: ExistingConnection[] = [];
  for (const candidate of candidates) {
    const usage = input.usage?.find((item) => item.providerId === candidate.providerId);
    const entry = input.entries?.find((item) => item.provider === candidate.providerId);
    const signedIn = usage?.status === "available" && !usage.authRecovery;
    const detected = entry?.status === "ready";
    if (!candidate.isDefault || signedIn || detected)
      connections.push({
        providerId: candidate.providerId,
        name: candidate.name,
        isDefault: candidate.isDefault,
        setup: candidate.setup,
        enabled: candidate.enabled,
        signedIn,
        plan: usage?.planLabel ?? null,
      });
  }
  return connections;
}

interface Candidate {
  providerId: string;
  name: string;
  isDefault: boolean;
  setup: boolean;
  enabled: boolean;
}

function definitionCandidates(
  provider: string,
  providerLabel: string | undefined,
  definitions: readonly InstallationProvider[],
  serverId: string,
): Candidate[] {
  const family = groupInstallationProviders(definitions).find((entry) => entry.id === provider);
  const label = accountProviderLabel(provider, providerLabel);
  const candidates: Candidate[] = [];
  for (const account of family?.accounts ?? []) {
    const bound = account.definitions.find((entry) => entry.bindings[serverId]);
    if (!bound) continue;
    const isDefault = account.id === `default/${provider}`;
    candidates.push({
      providerId: bound.bindings[serverId]!,
      name: isDefault ? label : account.name,
      isDefault,
      setup: account.definitions.some((entry) => entry.accountSetup !== undefined),
      enabled: account.enabled,
    });
  }
  return candidates;
}

/** Outside an installation the daemon's catalog is the only list of connections. */
function catalogCandidates(
  provider: string,
  providerLabel: string | undefined,
  entries: ConnectionInput["entries"],
): Candidate[] {
  const label = accountProviderLabel(provider, providerLabel);
  return (entries ?? [])
    .filter(
      (entry) => entry.provider === provider || entry.provider.startsWith(`${provider}-account-`),
    )
    .map((entry) => ({
      providerId: entry.provider,
      name: entry.label ?? label,
      isDefault: entry.provider === provider,
      setup: entry.provider !== provider,
      enabled: true,
    }));
}

/** "Claude 1", or "<Provider> on Host" with its plan or sign-in confirmation status. */
export function describeExistingConnection(
  connection: ExistingConnection,
  where: "Host" | "host",
): string {
  if (!connection.isDefault) return connection.name;
  const label = `${connection.name} on ${where}`;
  const plan = connection.plan ? ` (${connection.plan})` : "";
  if (connection.signedIn) return `${label}${plan}`;
  return `${label} (sign-in not confirmed)`;
}
