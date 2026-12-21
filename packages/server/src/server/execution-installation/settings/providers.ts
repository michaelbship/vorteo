import type { ExecutionEnvironmentKind } from "@getpaseo/protocol/execution-installation";
import type { InstallationSettings } from "@getpaseo/protocol/installation-settings";
import type { PluginListItem } from "@getpaseo/protocol/messages";
import { isDeepStrictEqual } from "node:util";
import {
  InstallationProviderSchema,
  InstallationProviderPolicySchema,
  type InstallationProvider,
} from "@getpaseo/protocol/installation-provider";
import {
  isValidGenericAccountBase,
  type ProviderOverrides,
} from "@getpaseo/protocol/provider-config";
import { resolveProviderType } from "@getpaseo/protocol/provider-preferences";
import { gatewayAddressAllowed } from "../../gateway/gateway-address.js";
import { normalizeGatewayAddress } from "../../gateway/gateway-client.js";

const policyKeys = InstallationProviderPolicySchema.keyof().options;

/** Matching labels are never account identity. Unverified bindings remain distinct. */
export function readInstallationProviders(
  serverId: string,
  providers: ProviderOverrides,
): InstallationProvider[] {
  return Object.entries(providers)
    .filter(([, provider]) => !provider.removed)
    .map(([localId, provider]) => {
      const accountId = provider.installationAccountId;
      const policy: Record<string, unknown> = {};
      for (const key of policyKeys) if (provider[key] !== undefined) policy[key] = provider[key];
      return InstallationProviderSchema.parse({
        id: accountId
          ? `account/${accountId}`
          : `environment/${encodeURIComponent(serverId)}/${localId}`,
        providerType: resolveProviderType(localId, providers),
        ...(accountId ? { accountId } : {}),
        bindings: { [serverId]: localId },
        policy,
      });
    })
    .sort((left, right) => left.id.localeCompare(right.id));
}

/** Preserve the union in every candidate, and require a choice for competing portable values. */
export function mergeInstallationProviders(observations: Record<string, InstallationProvider[]>) {
  const definitions = new Map<string, InstallationProvider[]>();
  for (const [serverId, items] of Object.entries(observations)) {
    const observedBindings = new Set<string>();
    for (const item of items) {
      const validated = InstallationProviderSchema.parse(item);
      if (Object.keys(validated.bindings).length !== 1 || !validated.bindings[serverId])
        throw new Error("A provider observation cannot assign bindings in another environment");
      const localId = validated.bindings[serverId];
      const expectedId = validated.accountId
        ? `account/${validated.accountId}`
        : `environment/${encodeURIComponent(serverId)}/${localId}`;
      if (validated.id !== expectedId)
        throw new Error("Provider observation has a conflicting identity");
      if (observedBindings.has(localId)) throw new Error("Duplicate local provider binding");
      observedBindings.add(localId);
      const group = definitions.get(validated.id) ?? [];
      if (group.some((entry) => entry.bindings[serverId]))
        throw new Error("An account has multiple provider bindings in one environment");
      group.push(validated);
      definitions.set(validated.id, group);
    }
  }
  const conflicts: string[] = [];
  const candidates: Record<string, InstallationProvider[]> = {};
  for (const serverId of Object.keys(observations)) candidates[serverId] = [];
  for (const [id, choices] of definitions) {
    const first = choices[0]!;
    if (
      choices.some(
        (entry) => entry.providerType !== first.providerType || entry.accountId !== first.accountId,
      )
    )
      throw new Error("Provider identity has conflicting account or runtime types");
    if (choices.some((entry) => !isDeepStrictEqual(entry.policy, first.policy))) conflicts.push(id);
    const bindings = Object.fromEntries(choices.flatMap((entry) => Object.entries(entry.bindings)));
    for (const [serverId, catalog] of Object.entries(candidates)) {
      const chosen = choices.find((entry) => entry.bindings[serverId]) ?? first;
      catalog.push(structuredClone({ ...chosen, bindings }));
    }
  }
  for (const catalog of Object.values(candidates))
    catalog.sort((left, right) => left.id.localeCompare(right.id));
  return { candidates, conflicts: conflicts.sort(), needsReview: conflicts.length > 0 };
}

function localProvider(providers: ProviderOverrides, id: string) {
  return Object.hasOwn(providers, id) ? providers[id] : undefined;
}

// Discovery can precede the daemon's provider defaults. A display label alone needs
// no local override. Never manufacture a runtime binding or apply account policy.
function isPluginLabelOnly(definition: InstallationProvider, localId: string) {
  return (
    definition.id.startsWith("plugin/") &&
    definition.providerType === localId &&
    !definition.accountId &&
    !definition.accountSetup &&
    Object.keys(definition.policy).every((key) => key === "label")
  );
}

/** Returns a full local replacement, not a merge patch. Omitted portable fields are removed. */
export function projectInstallationProviders(
  definitions: readonly InstallationProvider[],
  serverId: string,
  local: ProviderOverrides,
  excludedIds: readonly string[] = [],
): ProviderOverrides {
  const projected = structuredClone(local);
  const seen = new Set<string>();
  for (const definition of definitions) {
    const localId = definition.bindings[serverId];
    if (!localId) continue;
    const provider = localProvider(local, localId);
    if (seen.has(localId)) throw new Error("Several shared providers use the same local binding");
    seen.add(localId);
    const disabled = definition.removed || excludedIds.includes(definition.id);
    if (!provider && isPluginLabelOnly(definition, localId)) continue;
    if (disabled && (!provider || provider.removed)) {
      if (provider) projected[localId]!.enabled = false;
      continue;
    }
    if (
      !provider ||
      provider.removed ||
      resolveProviderType(localId, local) !== definition.providerType
    )
      throw new Error("The shared provider needs a matching local runtime binding");
    if (provider.installationAccountId !== definition.accountId)
      throw new Error("The shared provider account binding changed");
    const next = projected[localId]!;
    for (const key of policyKeys) delete next[key];
    Object.assign(next, structuredClone(definition.policy));
    if (disabled) next.enabled = false;
  }
  for (const [id, provider] of Object.entries(projected))
    if (!seen.has(id)) provider.enabled = false;
  return projected;
}

/** Persist portable replacements without replacing independent local runtime extensions. */
export function persistInstallationProviders(
  base: ProviderOverrides | undefined,
  projected: ProviderOverrides,
): ProviderOverrides {
  const result = structuredClone(base ?? {});
  for (const [id, provider] of Object.entries(projected)) {
    const retained = Object.hasOwn(result, id) ? result[id] : structuredClone(provider);
    for (const key of policyKeys) delete retained[key];
    for (const key of policyKeys)
      if (provider[key] !== undefined)
        Object.assign(retained, { [key]: structuredClone(provider[key]) });
    Object.defineProperty(result, id, {
      value: retained,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return result;
}

export function installationProvidersSettled(
  definitions: readonly InstallationProvider[],
  serverId: string,
  providers: ProviderOverrides,
  excludedIds: readonly string[] = [],
) {
  const expected = projectInstallationProviders(definitions, serverId, providers, excludedIds);
  return isDeepStrictEqual(
    readInstallationProviders(serverId, providers),
    readInstallationProviders(serverId, expected),
  );
}

/**
 * Model gateways and generic plugin accounts live strictly on the Home Host; legacy Dev
 * containers are never provisioned, bound, or projected for them.
 */
export function isHostOnlyProviderDefinition(definition: InstallationProvider): boolean {
  const provider = definition.accountSetup?.provider;
  return provider === "gateway" || provider === "generic";
}

/** A projected policy is not a complete account connection when an environment has no binding. */
export function installationAccountBindingsComplete(
  definitions: readonly InstallationProvider[],
  serverId: string,
  excludedIds: readonly string[] = [],
  environmentKind?: ExecutionEnvironmentKind,
): boolean {
  return definitions.every((definition) => {
    const inactive = definition.removed || definition.policy.enabled === false;
    if (inactive || excludedIds.includes(definition.id)) return true;
    // Model gateways and generic plugin accounts live strictly on the Home Host.
    if (environmentKind === "container" && isHostOnlyProviderDefinition(definition)) return true;
    // An environment's built-in provider entry (local id equal to its type, no account)
    // belongs to that environment by identity; another environment can never be missing it.
    // A named account, even one defined in a single environment, still needs every binding.
    if (
      definition.accountId === undefined &&
      definition.accountSetup === undefined &&
      definition.id.startsWith("environment/") &&
      Object.values(definition.bindings).every((localId) => localId === definition.providerType)
    )
      return true;
    const account =
      definition.accountId !== undefined ||
      definition.accountSetup !== undefined ||
      definition.providerType === "codex" ||
      definition.providerType === "claude";
    return !account || Object.hasOwn(definition.bindings, serverId);
  });
}

export function validateProviderAccountSetup(definition: InstallationProvider): void {
  const setup = definition.accountSetup;
  if (!setup) return;
  const providerId =
    setup.provider === "generic"
      ? `${setup.baseProviderId}-account-${setup.creationId}`
      : `${setup.provider}-account-${setup.creationId}`;
  let providerType: string = setup.provider;
  if (setup.provider === "generic") providerType = setup.baseProviderId;
  else if (setup.provider === "gateway") providerType = "claude";
  if (
    (setup.provider === "generic" && !isValidGenericAccountBase(setup.baseProviderId)) ||
    definition.providerType !== providerType ||
    (setup.signIn !== undefined && setup.provider !== "claude") ||
    Object.values(definition.bindings).some((id) => id !== providerId)
  )
    throw new Error(
      "Managed account setup must retain its provider type and deterministic binding IDs",
    );
  if (
    setup.provider === "gateway" &&
    (definition.accountId ||
      normalizeGatewayAddress(setup.address) !== setup.address ||
      !gatewayAddressAllowed(setup.address, setup.plainHttp === true))
  )
    throw new Error("A shared gateway needs its canonical address and matching transport consent");
}

/**
 * A saved gateway keeps its address, HTTP consent and creation. Moving it would need the old
 * key withdrawn from every environment before the existing binding is rebound, and that path
 * is not connected yet, so the owner removes the gateway and adds it again instead.
 */
// KNOWN-LIMITATION(gateway-address-immutable): a saved gateway's address and HTTP permission cannot be edited; accepted because withdrawing the old key everywhere and rebinding exists only in the authority and its tests, not on a production path; to close: call invalidateGatewayAddress on a committed address edit and gate the binding on gatewayAddressWithdrawalComplete, then lift this refusal.
export function changesSavedGatewayAddress(
  previous: readonly InstallationProvider[] = [],
  next: readonly InstallationProvider[] = [],
): boolean {
  return next.some((definition) => {
    const saved = previous.find((entry) => entry.id === definition.id)?.accountSetup;
    if (saved?.provider !== "gateway") return false;
    const setup = definition.accountSetup;
    return (
      setup?.provider !== "gateway" ||
      setup.creationId !== saved.creationId ||
      setup.address !== saved.address ||
      (setup.plainHttp === true) !== (saved.plainHttp === true)
    );
  });
}

/**
 * COMPAT(gatewayAccounts): added 2026-12-09. An owner client without the gateway capability never
 * sees gateway definitions, so its catalog save would delete them. Put each saved gateway back
 * after the nearest earlier entry the client kept. Returns null when the client's catalog names a
 * gateway itself, which it can only do by crafting the entry.
 */
export function withHiddenGatewayDefinitions(
  previous: readonly InstallationProvider[] = [],
  next: readonly InstallationProvider[],
): InstallationProvider[] | null {
  const hidden = new Set(
    previous.filter((entry) => entry.accountSetup?.provider === "gateway").map((entry) => entry.id),
  );
  if (next.some((entry) => hidden.has(entry.id) || entry.accountSetup?.provider === "gateway"))
    return null;
  const result = [...next];
  previous.forEach((entry, index) => {
    if (!hidden.has(entry.id)) return;
    let at = 0;
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
      const found = result.findIndex((kept) => kept.id === previous[earlier].id);
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    result.splice(at, 0, structuredClone(entry));
  });
  return result;
}

function unboundGateway(definition: InstallationProvider, serverId: string): boolean {
  return (
    definition.accountSetup?.provider === "gateway" &&
    !definition.removed &&
    !Object.hasOwn(definition.bindings, serverId)
  );
}

/** Whether a saved gateway still has no binding for this environment. */
export function gatewayBindingsMissing(
  definitions: readonly InstallationProvider[],
  serverId: string,
): boolean {
  return definitions.some((definition) => unboundGateway(definition, serverId));
}

/** Bind every saved gateway to these environments where it is not bound yet. */
export function withGatewayBindings(
  definitions: readonly InstallationProvider[],
  serverIds: readonly string[],
): InstallationProvider[] {
  return definitions.map((definition) => {
    const missing = serverIds.filter((serverId) => unboundGateway(definition, serverId));
    if (!missing.length || definition.accountSetup?.provider !== "gateway") return definition;
    const localId = `gateway-account-${definition.accountSetup.creationId}`;
    const bindings = { ...definition.bindings };
    for (const serverId of missing) bindings[serverId] = localId;
    return { ...definition, bindings };
  });
}

/** Add only plugin-owned runtime bindings. Never import subsequent daemon policy drift. */
interface PluginProviderEnrollment {
  settings: InstallationSettings;
  serverId: string;
  plugins: readonly PluginListItem[];
  providers: ProviderOverrides;
}

function approvedPluginRegistration(plugin: PluginListItem, input: PluginProviderEnrollment) {
  const approved = input.settings.plugins?.find((entry) => entry.id === plugin.id);
  const excluded = input.settings.resourceExclusions[input.serverId]?.pluginIds ?? [];
  if (!plugin.enabled || plugin.status !== "running" || excluded.includes(plugin.id)) return false;
  // Built-ins run independently of the external plugin switch. Reject ambiguous origins.
  if (plugin.builtin) {
    return (
      !approved &&
      plugin.path === "" &&
      !plugin.installation &&
      !plugin.source &&
      !plugin.resolvedSource &&
      !plugin.npm
    );
  }
  if (!input.settings.pluginsEnabled || !approved?.enabled) return false;
  return approved.source.kind === "directory"
    ? plugin.installation?.identity.kind === "directory"
    : isDeepStrictEqual(approved.source, plugin.resolvedSource);
}

function canBindPluginProvider(id: string, plugin: PluginListItem, providers: ProviderOverrides) {
  const local = localProvider(providers, id);
  if (!local) return plugin.builtin === true;
  if (local.removed) return false;
  if (local.extends || local.installationAccountId || resolveProviderType(id, providers) !== id)
    throw new Error("Plugin provider has a conflicting local account or runtime binding");
  return true;
}

export function enrollInstallationPluginProviders(
  input: PluginProviderEnrollment,
): InstallationProvider[] {
  const definitions = structuredClone(input.settings.providerDefinitions ?? []);
  for (const plugin of input.plugins) {
    if (!approvedPluginRegistration(plugin, input)) continue;
    for (const registration of plugin.providers ?? []) {
      if (!canBindPluginProvider(registration.id, plugin, input.providers)) continue;
      const bound = definitions.find((entry) => entry.bindings[input.serverId] === registration.id);
      if (bound) continue;
      const id = `plugin/${encodeURIComponent(plugin.id)}/${encodeURIComponent(registration.id)}`;
      const existing = definitions.find((entry) => entry.id === id);
      if (existing) {
        if (
          existing.accountId ||
          existing.accountSetup ||
          existing.providerType !== registration.id
        )
          throw new Error("Plugin provider has a conflicting shared identity");
        existing.bindings[input.serverId] = registration.id;
      } else {
        definitions.push({
          id,
          providerType: registration.id,
          bindings: { [input.serverId]: registration.id },
          // No `enabled`: the provider follows Host detection until the owner chooses.
          policy: { label: registration.label || registration.id },
        });
      }
    }
  }
  return definitions;
}
