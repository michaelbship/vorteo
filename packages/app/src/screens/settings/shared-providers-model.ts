import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import { AGENT_PROVIDER_DEFINITIONS } from "@getpaseo/protocol/provider-manifest";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { providerConnectionAction } from "@/provider-usage/connection-action";
import type { ProviderUsage } from "@/provider-usage/types";

/** One environment's provider snapshot, as each daemon reports it. */
export interface ProviderDetectionSource {
  serverId: string;
  kind: "host" | "container";
  /** Undefined while the snapshot is still loading. */
  entries:
    | readonly { provider: string; status: string; detected?: ProviderSnapshotEntry["detected"] }[]
    | undefined;
}

export interface ProviderAccount {
  id: string;
  name: string;
  enabled: boolean;
  /** True when this row represents the Host CLI's auto-detected default sign-in. */
  isDefault?: boolean;
  definitions: InstallationProvider[];
}
export interface ProviderFamily {
  id: string;
  name: string;
  enabled: boolean;
  /** Its CLI was found in at least one environment. Null while snapshots are still loading. */
  installed: boolean | null;
  /** A saved choice or a connection gives this provider a place in the main list. */
  controllable: boolean;
  /** A bound account survives temporary failures, loading and an explicit Off choice. */
  connected: boolean;
  accounts: ProviderAccount[];
}

type Detection = "ready" | "installed" | "missing" | "unknown";

/**
 * "error" means the CLI ran and failed (for example it needs sign-in), so it is installed. A
 * found sign-in the daemon reports signed out is installed too, though unavailable; one whose
 * check could not finish says nothing about the CLI, so it is unknown.
 */
function detectIn(definition: InstallationProvider, source: ProviderDetectionSource): Detection {
  const localId = definition.bindings[source.serverId];
  if (!localId) return "missing";
  if (!source.entries) return "unknown";
  const entry = source.entries.find((candidate) => candidate.provider === localId);
  const status = entry?.status;
  if (status === "ready") return "ready";
  if (entry?.detected === "check-failed") return "unknown";
  if (status === "error" || entry?.detected === "signed-out") return "installed";
  if (status === "loading") return "unknown";
  return "missing";
}

function installedAnywhere(
  definition: InstallationProvider,
  sources: readonly ProviderDetectionSource[],
): boolean | null {
  const states = sources.map((source) => detectIn(definition, source));
  if (states.some((state) => state === "ready" || state === "installed")) return true;
  return states.includes("unknown") || sources.length === 0 ? null : false;
}

/**
 * Whether a shared provider is on. An explicit owner choice always wins. Without one, a
 * provider is on only while the Host reports it ready: its CLI is on the Host service PATH
 * and it is configured and signed in. Detection is never written back as a choice.
 */
export function providerEnabled(
  definition: InstallationProvider,
  sources: readonly ProviderDetectionSource[],
): boolean {
  if (definition.policy.enabled !== undefined) return definition.policy.enabled;
  // Installations always have a Host; the fallback keeps a Dev-only view usable.
  const host = sources.find((source) => source.kind === "host") ?? sources[0];
  return host ? detectIn(definition, host) === "ready" : false;
}

/**
 * A provider's display name. Built-in providers use the manifest label. Plugin providers have no
 * manifest entry, so they use the label the plugin registered (policy.label on its plugin/
 * definition). Account definitions are skipped on purpose: their policy.label names one
 * connection, such as "Claude 1", not the provider.
 */
function familyName(
  type: string,
  definitions: readonly InstallationProvider[],
  manifestLabel: string | undefined,
): string {
  if (manifestLabel) return manifestLabel;
  const plugin = definitions.find(
    (definition) =>
      definition.providerType === type &&
      definition.id.startsWith("plugin/") &&
      definition.policy.label,
  );
  if (plugin) return plugin.policy.label!;
  return type.replace(
    /(^|[-_ ])(\w)/g,
    (_, separator: string, letter: string) => `${separator ? " " : ""}${letter.toUpperCase()}`,
  );
}

/**
 * An untouched auto-detected Host CLI sign-in belongs in the unified account list only while
 * signed in; once signed out it leaves quietly instead of showing a ghost row. Explicit On/Off
 * switches stay visible so owner choices remain reversible.
 */
function isHiddenSignedOutDefault(account: ProviderAccount): boolean {
  return (
    account.isDefault === true &&
    !account.enabled &&
    !account.definitions.some(hasSavedConnection) &&
    account.definitions.every((entry) => entry.policy.enabled === undefined)
  );
}

function addFamilyAccount(
  family: ProviderFamily,
  definition: InstallationProvider,
  enabled: boolean,
) {
  const isDefault =
    !definition.accountId && Object.values(definition.bindings).every((id) => id === family.id);
  const id = isDefault ? `default/${family.id}` : definition.id;
  const account = family.accounts.find((entry) => entry.id === id);
  if (account) {
    account.definitions.push(definition);
    account.enabled ||= enabled;
    return;
  }
  family.accounts.push({
    id,
    name: definition.policy.label ?? (isDefault ? `${family.name} on Host` : family.name),
    enabled,
    ...(isDefault ? { isDefault: true } : {}),
    definitions: [definition],
  });
}

function pruneSignedOutDefaults(families: Iterable<ProviderFamily>) {
  for (const family of families) {
    family.accounts = family.accounts.filter((account) => !isHiddenSignedOutDefault(account));
  }
}

export function groupInstallationProviders(
  definitions: readonly InstallationProvider[],
  visibility: "active" | "removed" = "active",
  sources: readonly ProviderDetectionSource[] = [],
): ProviderFamily[] {
  const families = new Map<string, ProviderFamily>();
  const host = sources.find((source) => source.kind === "host") ?? sources[0];
  const subscriptions = definitions.filter((entry) => entry.accountSetup?.provider !== "gateway");
  for (const definition of subscriptions) {
    if ((definition.removed === true) !== (visibility === "removed")) continue;
    const type = definition.providerType;
    const manifest = AGENT_PROVIDER_DEFINITIONS.find((entry) => entry.id === type);
    let family = families.get(type);
    if (!family) {
      family = {
        id: type,
        name: familyName(type, subscriptions, manifest?.label),
        enabled: false,
        installed: false,
        controllable: false,
        connected: false,
        accounts: [],
      };
      families.set(type, family);
    }
    const enabled = providerEnabled(definition, sources);
    family.enabled ||= enabled;
    const installed = installedAnywhere(definition, sources);
    family.connected ||= hasConnection(definition, host);
    family.controllable ||= family.connected || definition.policy.enabled !== undefined;
    if (installed === true || family.installed === true) family.installed = true;
    else if (installed === null) family.installed = null;
    addFamilyAccount(family, definition, enabled);
  }
  if (visibility === "active" && sources.length > 0) pruneSignedOutDefaults(families.values());
  return [...families.values()];
}

// A default CLI binding has no saved identity. Its connection comes from Host detection.
function hasConnection(
  entry: InstallationProvider,
  host: ProviderDetectionSource | undefined,
): boolean {
  return hasSavedConnection(entry) || Boolean(host && detectIn(entry, host) === "ready");
}

function hasSavedConnection(entry: InstallationProvider): boolean {
  const bindings = Object.values(entry.bindings);
  if (entry.accountId || entry.accountSetup) return bindings.length > 0;
  // Catalog migration retains the local account id even when the creation record is absent.
  return (
    entry.id.startsWith("environment/") &&
    bindings.some((id) => id.startsWith(`${entry.providerType}-account-`))
  );
}

/** A saved Off choice must remain reversible even when the daemon stops probing the CLI. */
export function providerFamilyAction(
  family: ProviderFamily,
  firstConnection: ConnectionSignIn | null,
) {
  if (!family.controllable) return null;
  if (
    family.accounts.some((account) =>
      account.definitions.some((entry) => entry.policy.enabled === false),
    )
  )
    return "switch";
  if (firstConnection) return "interactive";
  if (family.connected) return "switch";
  return family.installed === true ? "host" : null;
}

/** Keep the same grouping for rendering, drag sorting and accessible movement. */
export function providerFamilyGroup(family: ProviderFamily): "on" | "off" | "available" {
  if (!family.controllable) return "available";
  return family.enabled ? "on" : "off";
}

/**
 * Snapshot entries that belong in Needs attention. A failing provider counts only when it
 * is on: a provider the owner never enabled and the Host cannot use is off, not broken.
 * A signed-out CLI without a saved account or previous grant still needs setup.
 */
export function providersNeedingAttention<
  T extends {
    provider: string;
    status: string;
    enabled?: boolean;
    detected?: ProviderSnapshotEntry["detected"];
    hostGrantExpiresAt?: number;
  },
>(input: {
  entries: readonly T[];
  serverId: string;
  definitions: readonly InstallationProvider[] | undefined;
  sources: readonly ProviderDetectionSource[];
}): T[] {
  return input.entries.filter((entry) => {
    if (entry.enabled === false || entry.status !== "error") return false;
    const definition = input.definitions?.find(
      (candidate) => !candidate.removed && candidate.bindings[input.serverId] === entry.provider,
    );
    // A CLI's default binding has no sign-in history. Keep failures for named
    // connections and previously granted credentials, including expired grants.
    if (
      entry.detected === "signed-out" &&
      entry.hostGrantExpiresAt === undefined &&
      !(definition && hasSavedConnection(definition))
    )
      return false;
    return definition ? providerEnabled(definition, input.sources) : true;
  });
}

export function addProviderSections(families: readonly ProviderFamily[]) {
  const available = families.filter((family) => providerFamilyGroup(family) === "available");
  return {
    ready: available.filter((family) => family.installed === true),
    remaining: available.filter((family) => family.installed !== true),
  };
}

// Only include commands verified against the CLI. Never interpolate an id or diagnostic.
const SIGN_IN_COMMANDS = new Map([
  ["grok", "grok login --device-auth"], // Grok CLI 1.0.112
]);

export function providerSignInCommand(providerType: string) {
  return SIGN_IN_COMMANDS.get(providerType);
}

const INSTALL_COMMANDS = new Map<string, string>([
  ["claude", "curl -fsSL https://claude.ai/install.sh | bash"],
  ["codex", "npm install -g @openai/codex"],
  ["opencode", "npm install -g opencode-ai"],
  ["pi", "npm install -g --ignore-scripts @earendil-works/pi-coding-agent"],
  ["copilot", "npm install -g @github/copilot"],
  ["omp", "curl -fsSL https://omp.sh/install | sh"],
  ["antigravity", "curl -fsSL https://antigravity.google/cli/install.sh | bash"],
  ["grok", "curl -fsSL https://x.ai/cli/install.sh | bash"],
  ["muse", "curl -fsSL https://dev.meta.ai/install.sh | bash"],
]);

export function providerInstallCommand(providerType: string): string | undefined {
  return INSTALL_COMMANDS.get(providerType);
}

export function providerInstallHint(providerType: string): string {
  const command = providerInstallCommand(providerType);
  return command
    ? `Install on the Host with ${command}, then sign in.`
    : "Install its CLI on the Host, then sign in.";
}

/** One environment's view of its providers, enough to tell which connections need a sign-in. */
export interface SignInSource {
  serverId: string;
  kind: "host" | "container";
  /** The daemon's provider config, which records each account's base provider. */
  providers: MutableDaemonConfig["providers"] | undefined;
  entries:
    | readonly Pick<
        ProviderSnapshotEntry,
        "provider" | "status" | "enabled" | "hostCredentialUnavailable" | "hostGrantExpiresAt"
      >[]
    | undefined;
  usage: readonly ProviderUsage[] | undefined;
}

/** A connection that needs the owner to sign in, and where that sign-in runs. */
export interface ConnectionSignIn {
  accountId: string;
  serverId: string;
  /** The connection's provider id in that environment. */
  providerId: string;
  action: "Connect" | "Reconnect";
  usage: ProviderUsage | undefined;
}

/**
 * Whether one connection is signed out ("Connect") or expired ("Reconnect"). Sign-ins run on
 * Host whenever the connection exists there; the Dev container receives access from Host.
 */
export function connectionSignIn(
  account: ProviderAccount,
  sources: readonly SignInSource[],
): ConnectionSignIn | null {
  if (!account.enabled) return null;
  const ordered = [
    ...sources.filter((source) => source.kind === "host"),
    ...sources.filter((source) => source.kind !== "host"),
  ];
  for (const source of ordered) {
    const definition = account.definitions.find((entry) => entry.bindings[source.serverId]);
    const providerId = definition?.bindings[source.serverId];
    if (!providerId) continue;
    const usage = source.usage?.find((entry) => entry.providerId === providerId);
    const action = providerConnectionAction({
      providerId,
      providers: source.providers,
      usage,
      snapshot: source.entries?.find((entry) => entry.provider === providerId),
    });
    // Wait for the snapshot before calling a Claude connection signed out; it settles readiness.
    if (action === "Connect" && !source.entries) return null;
    return action
      ? { accountId: account.id, serverId: source.serverId, providerId, action, usage }
      : null;
  }
  return null;
}

/** Every enabled connection that needs a sign-in, in provider and connection order. */
export function connectionsNeedingSignIn(
  families: readonly ProviderFamily[],
  sources: readonly SignInSource[],
): (ConnectionSignIn & { name: string })[] {
  return families.flatMap((family) =>
    family.accounts.flatMap((account) => {
      const signIn = connectionSignIn(account, sources);
      return signIn ? [{ ...signIn, name: connectionLabel(family, account) }] : [];
    }),
  );
}

/** The default connection reads as "<Provider> on Host" rather than legacy "Default connection". */
export function connectionLabel(family: Pick<ProviderFamily, "name">, account: ProviderAccount) {
  return account.name === "Default connection" ? `${family.name} on Host` : account.name;
}

/**
 * The only connection needs its first interactive sign-in. Offer that action once in the card.
 */
export function awaitingFirstConnection(
  family: ProviderFamily,
  sources: readonly SignInSource[],
): ConnectionSignIn | null {
  if (family.installed !== true || family.accounts.length !== 1) return null;
  if (family.accounts[0]!.definitions.some(hasSavedConnection)) return null;
  const signIn = connectionSignIn(family.accounts[0]!, sources);
  return signIn?.action === "Connect" ? signIn : null;
}
