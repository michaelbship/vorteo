import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import type { InstallationSettingsUpdate } from "@getpaseo/protocol/installation-settings";
import type { ProviderSecretsStatus } from "@getpaseo/protocol/provider-secrets";
import { GatewayListResultSchema } from "@getpaseo/protocol/provider-gateway-test";
import { OwnerAccessExpired } from "@/execution-installation/client";
import {
  InstallationSettingsConflictError,
  requestInstallationSettings,
  type GatewayAwareInstallationSettings,
} from "@/execution-installation/settings";
import type { ManagedGatewayReadback, ManagedGatewayTransport } from "./managed-gateway-adapter";

export type ManagedGatewayDefinition = InstallationProvider & {
  accountSetup: Extract<NonNullable<InstallationProvider["accountSetup"]>, { provider: "gateway" }>;
};

export function isManagedGatewayDefinition(
  provider: InstallationProvider,
): provider is ManagedGatewayDefinition {
  return provider.accountSetup?.provider === "gateway";
}

export interface GatewayEnvironmentRuntime {
  serverId: string;
  kind: "host" | "dev";
  supported: boolean;
  entries: readonly ProviderSnapshotEntry[] | undefined;
}

type EnvironmentReadback = ManagedGatewayReadback["environments"][number];

function environmentCatalog(
  entry: ProviderSnapshotEntry | undefined,
  delivery: ProviderSecretsStatus["environments"][number] | undefined,
  hasKey: boolean | undefined,
): Pick<EnvironmentReadback, "key" | "catalog"> {
  if (delivery?.status === "failed")
    return { key: "delivery_failed", catalog: { outcome: "pending" } };
  if (hasKey === false) return { key: "key_missing", catalog: { outcome: "pending" } };
  if (delivery?.status !== "delivered") return { key: "pending", catalog: { outcome: "pending" } };
  if (!entry || entry.status === "loading" || !entry.enabled)
    return { key: "pending", catalog: { outcome: "pending" } };
  if (entry.errorCode === "gateway_key_missing")
    return { key: "key_missing", catalog: { outcome: "pending" } };
  if (entry.errorCode === "gateway_key_rejected")
    return { key: "key_rejected", catalog: { outcome: "key_rejected" } };
  if (entry.status === "ready") {
    return {
      key: "delivered",
      catalog: {
        outcome: "ok",
        models: (entry.models ?? [])
          .filter((model) => model.isSelectable !== false)
          .map((model) => model.id),
      },
    };
  }
  // KNOWN-LIMITATION(gateway-key-store-unusable-display): gateway_key_store_unusable shows here as "unreachable"; accepted because the entry's own error text names the folder problem and the state is rare; to close: add a "key folder unusable" state to the form with its own message.
  return {
    key: "delivered",
    catalog: { outcome: entry.errorCode === "gateway_bad_answer" ? "bad_answer" : "unreachable" },
  };
}

export function gatewayReadback(
  snapshot: GatewayAwareInstallationSettings,
  definition: ManagedGatewayDefinition,
  runtimes: readonly GatewayEnvironmentRuntime[],
  secretStatus?: ProviderSecretsStatus,
): ManagedGatewayReadback {
  return {
    definition: {
      definitionId: definition.id,
      revision: snapshot.revision,
      name: definition.policy.label ?? "Model gateway",
      address: definition.accountSetup.address,
      plainHttp: definition.accountSetup.plainHttp === true,
      hiddenModels: [],
    },
    environments: runtimes.map((runtime) => ({
      kind: runtime.kind,
      supported: runtime.supported,
      excluded:
        definition.policy.enabled === false ||
        (snapshot.settings?.resourceExclusions[runtime.serverId]?.providerIds?.includes(
          definition.id,
        ) ??
          false),
      ...environmentCatalog(
        runtime.entries?.find((entry) => entry.provider === definition.bindings[runtime.serverId]),
        secretStatus?.environments.find((environment) => environment.serverId === runtime.serverId),
        secretStatus ? secretStatus.secrets.length > 0 : undefined,
      ),
    })),
  };
}

interface OwnerGatewayTransportOptions {
  runtimes(): readonly GatewayEnvironmentRuntime[];
  save(update: InstallationSettingsUpdate): Promise<GatewayAwareInstallationSettings>;
  read?: typeof requestInstallationSettings;
  readSecretStatus?(definitionId: string): Promise<ProviderSecretsStatus | undefined>;
  refreshSecretStatus?(): void;
  fetch?: typeof fetch;
}

const OWNER_REQUEST_TIMEOUT_MS = 10_000;

type SettingsPatchCall = Parameters<ManagedGatewayTransport["patchAccount"]>[0];

function applyGatewayDraft(
  call: SettingsPatchCall,
  creationId: string,
  existing: ManagedGatewayDefinition | undefined,
  runtimes: readonly GatewayEnvironmentRuntime[],
): ManagedGatewayDefinition {
  const { draft, definitionId } = call;
  return {
    ...existing,
    id: definitionId,
    providerType: "claude",
    accountSetup: {
      provider: "gateway",
      creationId,
      address: draft.address,
      ...(draft.plainHttp ? { plainHttp: true } : {}),
    },
    bindings: gatewayBindings(existing?.bindings, creationId, runtimes),
    policy: { ...existing?.policy, label: draft.name },
  };
}

/**
 * Bind only environments whose daemon can hold a gateway account. An older Dev stays unbound and
 * shows "update required"; a later save binds it once it has been updated. Saved bindings stay.
 */
function gatewayBindings(
  existing: Record<string, string> | undefined,
  creationId: string,
  runtimes: readonly GatewayEnvironmentRuntime[],
): Record<string, string> {
  const bindings = { ...existing };
  for (const { serverId, supported } of runtimes)
    if (supported && !Object.hasOwn(bindings, serverId))
      bindings[serverId] = `gateway-account-${creationId}`;
  return bindings;
}

export function createGatewayOwnerTransport(
  options: OwnerGatewayTransportOptions,
): ManagedGatewayTransport {
  const read = options.read ?? requestInstallationSettings;
  const send = options.fetch ?? fetch;

  function ownerPost(path: string, body: unknown) {
    return send(path, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(OWNER_REQUEST_TIMEOUT_MS),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  return {
    async readAccount({ definitionId }) {
      try {
        const snapshot = await read();
        if (!snapshot.gatewayAccountsSupported) return { outcome: "update_required" };
        const definition = snapshot.settings?.providerDefinitions?.find(
          (entry) => entry.id === definitionId,
        );
        if (!definition || !isManagedGatewayDefinition(definition)) return { outcome: "not_found" };
        const status = await options.readSecretStatus?.(definitionId).catch(() => undefined);
        return {
          outcome: "ok",
          connection: gatewayReadback(snapshot, definition, options.runtimes(), status),
        };
      } catch (error) {
        return { outcome: error instanceof OwnerAccessExpired ? "owner_required" : "unreachable" };
      }
    },
    async testConnection(input) {
      const response = await ownerPost("/api/installation/owner/gateway/test", input);
      if (response.status === 401) return { outcome: "owner_required" };
      if (response.status === 404 || response.status === 409) return { outcome: "update_required" };
      if (!response.ok) return { outcome: "unreachable" };
      const result = GatewayListResultSchema.safeParse(await response.json().catch(() => null));
      return result.success ? result.data : { outcome: "bad_answer" };
    },
    async patchAccount(call) {
      try {
        const snapshot = await read();
        return await patchGatewaySettings(snapshot, call, options);
      } catch (error) {
        if (error instanceof OwnerAccessExpired) return { outcome: "owner_required" };
        if (error instanceof InstallationSettingsConflictError) return { outcome: "conflict" };
        return { outcome: "unconfirmed" };
      }
    },
    async removeAccount({ definitionId, expectedRevision }) {
      try {
        const snapshot = await read();
        return await removeGatewaySettings(snapshot, definitionId, expectedRevision, options);
      } catch (error) {
        if (error instanceof OwnerAccessExpired) return { outcome: "owner_required" };
        if (error instanceof InstallationSettingsConflictError) return { outcome: "conflict" };
        return { outcome: "unconfirmed" };
      }
    },
    async setKey(input) {
      const response = await ownerPost("/api/installation/owner/provider-secrets/set", input);
      if (response.status === 401) return { outcome: "owner_required" };
      if (response.status === 404) return { outcome: "update_required" };
      if (response.status === 409) return { outcome: "conflict" };
      if (!response.ok) return { outcome: "unconfirmed" };
      options.refreshSecretStatus?.();
      return { outcome: "saved" };
    },
  };
}

function matchesGatewayCreation(
  existing: ManagedGatewayDefinition,
  draft: Extract<SettingsPatchCall["draft"], { mode: "add" }>,
): boolean {
  const setup = existing.accountSetup;
  return (
    !existing.removed &&
    setup.creationId === draft.creationId &&
    setup.address === draft.address &&
    (setup.plainHttp === true) === draft.plainHttp &&
    existing.policy.label === draft.name
  );
}

async function patchGatewaySettings(
  snapshot: GatewayAwareInstallationSettings,
  call: SettingsPatchCall,
  options: OwnerGatewayTransportOptions,
): ReturnType<ManagedGatewayTransport["patchAccount"]> {
  const definitions = snapshot.settings?.providerDefinitions;
  if (!snapshot.gatewayAccountsSupported || !definitions) return { outcome: "update_required" };
  const { draft, definitionId } = call;
  const match = definitions.find((entry) => entry.id === definitionId);
  if (match && !isManagedGatewayDefinition(match)) return { outcome: "conflict" };
  if (draft.mode === "update" && (!match || draft.expectedRevision !== snapshot.revision))
    return { outcome: "conflict" };
  if (draft.mode === "add" && match) {
    return matchesGatewayCreation(match, draft)
      ? { outcome: "saved", connection: gatewayReadback(snapshot, match, options.runtimes()) }
      : { outcome: "conflict" };
  }
  const creationId = draft.mode === "add" ? draft.creationId : match?.accountSetup.creationId;
  if (!creationId) return { outcome: "conflict" };
  const next = applyGatewayDraft(call, creationId, match, options.runtimes());
  const providerDefinitions = match
    ? definitions.map((entry) => (entry.id === definitionId ? next : entry))
    : [...definitions, next];
  const saved = await options.save({
    expectedRevision: snapshot.revision,
    settings: { providerDefinitions },
  });
  return confirmedGatewayPatch(saved, definitionId, options.runtimes());
}

/**
 * Marks the gateway removed, keeping its entry as the tombstone the coordinator withdraws its key
 * by. Only from the revision the owner looked at; an already removed gateway counts as removed.
 */
async function removeGatewaySettings(
  snapshot: GatewayAwareInstallationSettings,
  definitionId: string,
  expectedRevision: number,
  options: OwnerGatewayTransportOptions,
): ReturnType<ManagedGatewayTransport["removeAccount"]> {
  const definitions = snapshot.settings?.providerDefinitions;
  if (!snapshot.gatewayAccountsSupported || !definitions) return { outcome: "update_required" };
  const match = definitions.find((entry) => entry.id === definitionId);
  if (!match || !isManagedGatewayDefinition(match)) return { outcome: "conflict" };
  if (match.removed) return { outcome: "removed" };
  if (expectedRevision !== snapshot.revision) return { outcome: "conflict" };
  const saved = await options.save({
    expectedRevision: snapshot.revision,
    settings: {
      providerDefinitions: definitions.map((entry) =>
        entry.id === definitionId
          ? Object.assign(structuredClone(entry), { removed: true })
          : entry,
      ),
    },
  });
  if (!saved.gatewayAccountsSupported) return { outcome: "update_required" };
  const confirmed = saved.settings?.providerDefinitions?.find((entry) => entry.id === definitionId);
  return !confirmed || confirmed.removed ? { outcome: "removed" } : { outcome: "unconfirmed" };
}

function confirmedGatewayPatch(
  snapshot: GatewayAwareInstallationSettings,
  definitionId: string,
  runtimes: readonly GatewayEnvironmentRuntime[],
): Awaited<ReturnType<ManagedGatewayTransport["patchAccount"]>> {
  if (!snapshot.gatewayAccountsSupported) return { outcome: "update_required" };
  const confirmed = snapshot.settings?.providerDefinitions?.find(
    (entry) => entry.id === definitionId,
  );
  if (!confirmed || !isManagedGatewayDefinition(confirmed)) return { outcome: "unconfirmed" };
  return { outcome: "saved", connection: gatewayReadback(snapshot, confirmed, runtimes) };
}
