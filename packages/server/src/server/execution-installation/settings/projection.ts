import { isHostOnlyProviderDefinition, projectInstallationProviders } from "./providers.js";
import type { ExecutionEnvironmentKind } from "@getpaseo/protocol/execution-installation";
import { installationResourceRevision } from "./resource-bindings.js";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { DEFAULT_TERMINAL_PROFILES } from "@getpaseo/protocol/terminal-profiles";
import {
  InstallationSettingsSchema,
  UNSET_ACCOUNT_ORDER_MOVES,
  UNSET_PAID_USAGE,
  type PaidUsageAccountChoice,
  installationProviderReference,
  localInstallationProvider,
  type InstallationProjectPolicy,
  type InstallationSettings,
} from "@getpaseo/protocol/installation-settings";
import { composeEnvironmentSystemPrompt, readUserSystemPrompt } from "./instructions.js";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import { localPrimaryConnection } from "./primary-connection.js";
import { projectTimeZone } from "./time-zone.js";

export class InstallationAccountBindingUnavailable extends Error {
  constructor(readonly reference: string) {
    super("The shared account needs a unique binding in this environment.");
    this.name = "InstallationAccountBindingUnavailable";
  }
}

/** Pick known policy values only. Never journal the daemon config or extension fields. */
export function readInstallationSettings(
  config: MutableDaemonConfig,
  installationInstructions: readonly string[] = [],
): InstallationSettings {
  return InstallationSettingsSchema.parse({
    browserTools: { enabled: config.browserTools.enabled },
    skills: { selection: config.skills?.selection ?? { mode: "all" } },
    mcp: { injectIntoAgents: config.mcp.injectIntoAgents },
    appendSystemPrompt: readUserSystemPrompt(config.appendSystemPrompt, installationInstructions),
    autoArchiveAfterMerge: config.autoArchiveAfterMerge,
    enableTerminalAgentHooks: config.enableTerminalAgentHooks,
    metadataGeneration: {
      providers: config.metadataGeneration.providers.map(
        ({ provider, model, thinkingOptionId }) => ({
          provider: installationProviderReference(provider, config.providers),
          ...(model === undefined ? {} : { model }),
          ...(thinkingOptionId === undefined ? {} : { thinkingOptionId }),
        }),
      ),
    },
    pluginsEnabled: config.pluginsEnabled ?? false,
    terminalProfiles: (config.terminalProfiles ?? DEFAULT_TERMINAL_PROFILES).map(
      ({ id, name, command, args, icon }) => {
        const profile: InstallationSettings["terminalProfiles"][number] = { id, name, command };
        if (args !== undefined) profile.args = args;
        if (icon !== undefined) profile.icon = icon;
        return profile;
      },
    ),
    resourceExclusions: {},
  });
}

/**
 * The daemon's copy of the project policies, with accounts named by their local provider id in
 * that environment so client choosers can filter without the shared catalog.
 */
export function localProjectPolicies(
  settings: InstallationSettings,
  serverId: string,
): Record<string, InstallationProjectPolicy> {
  const policies = structuredClone(settings.projectPolicies ?? {});
  for (const policy of Object.values(policies)) {
    if (!policy.providerIds) continue;
    policy.providerIds = policy.providerIds.flatMap((id) => {
      const local = settings.providerDefinitions?.find((entry) => entry.id === id)?.bindings[
        serverId
      ];
      return local ? [local] : [];
    });
  }
  return policies;
}

/** Daemons that support Automatic always report its marker, false until a coordinator sets it. */
function automaticAware(localConfig: MutableDaemonConfig): boolean {
  return localConfig.installationPrimaryConnectionAutomatic !== undefined;
}

/** Same capability rule as the time zone: daemons that follow the account order report the key. */
function projectAccountOrderMoves(
  settings: Pick<InstallationSettings, "accountOrderMoves">,
  localConfig: MutableDaemonConfig,
): { accountOrderMoves?: NonNullable<MutableDaemonConfig["accountOrderMoves"]> } {
  if (localConfig.accountOrderMoves === undefined) return {};
  return { accountOrderMoves: { ...(settings.accountOrderMoves ?? UNSET_ACCOUNT_ORDER_MOVES) } };
}

/**
 * "When a plan runs out", with each account's choice keyed by this daemon's local account id
 * (the definition's binding for it). Shared between projection and daemon-side admission checks.
 */
export function localPaidUsage(
  settings: Pick<InstallationSettings, "paidUsage" | "providerDefinitions">,
  serverId: string,
): NonNullable<MutableDaemonConfig["paidUsage"]> {
  const paid = settings.paidUsage ?? UNSET_PAID_USAGE;
  const accounts: Record<string, PaidUsageAccountChoice> = {};
  for (const definition of settings.providerDefinitions ?? []) {
    const local = definition.bindings[serverId];
    const choice = paid.accounts[definition.id];
    if (local && choice) accounts[local] = choice;
  }
  return { mode: paid.mode, accounts };
}

/**
 * Same capability rule: daemons that know the setting always report the key; older ones never
 * receive it.
 */
function projectPaidUsage(
  settings: Pick<InstallationSettings, "paidUsage" | "providerDefinitions">,
  localConfig: MutableDaemonConfig,
  serverId: string,
): { paidUsage?: NonNullable<MutableDaemonConfig["paidUsage"]> } {
  if (localConfig.paidUsage === undefined) return {};
  return { paidUsage: localPaidUsage(settings, serverId) };
}

/**
 * The definitions a daemon receives. COMPAT(primaryConnectionAutomatic): added 2026-11-25,
 * remove after 2027-05-25. Older daemons parse definitions strictly and reject the Automatic
 * policy key, so it goes only to daemons that support Automatic.
 */
function daemonDefinitions(
  definitions: InstallationProvider[],
  localConfig: MutableDaemonConfig,
): InstallationProvider[] {
  if (automaticAware(localConfig)) return definitions;
  return definitions.map((definition) => {
    if (definition.policy.automaticPrimary === undefined) return definition;
    const { automaticPrimary: _automatic, ...policy } = definition.policy;
    return { ...definition, policy };
  });
}

function projectedProviderDefinitions(
  definitions: readonly InstallationProvider[] | undefined,
  environmentKind: ExecutionEnvironmentKind | undefined,
): InstallationProvider[] | undefined {
  if (!definitions) return undefined;
  if (environmentKind === "container") {
    return definitions.filter((definition) => !isHostOnlyProviderDefinition(definition));
  }
  return [...definitions];
}

export function projectInstallationSettings(
  settings: InstallationSettings,
  serverId: string,
  localConfig: MutableDaemonConfig,
  installationInstructions = "",
  environmentKind?: ExecutionEnvironmentKind,
) {
  const exclusions = settings.resourceExclusions[serverId];
  const projectedDefinitions = projectedProviderDefinitions(
    settings.providerDefinitions,
    environmentKind,
  );
  let effectiveProviders = localConfig.providers;
  if (projectedDefinitions) {
    try {
      effectiveProviders = projectInstallationProviders(
        projectedDefinitions,
        serverId,
        localConfig.providers,
        exclusions?.providerIds,
      );
    } catch {
      throw new InstallationAccountBindingUnavailable("provider-definition");
    }
  }
  const saved = localConfig.installationResourceBindings;
  const localTerminals = [
    ...(localConfig.terminalProfiles ?? DEFAULT_TERMINAL_PROFILES),
    ...(saved?.terminalProfiles ?? []),
  ];
  const localProviders = [
    ...localConfig.metadataGeneration.providers,
    ...(saved?.metadataProviders ?? []),
  ];
  const retainedTerminals = settings.terminalProfiles.flatMap((profile) => {
    if (!exclusions?.terminalProfileIds.includes(profile.id)) return [];
    const local = localTerminals.find((entry) => entry.id === profile.id);
    return local ? [local] : [];
  });
  const metadataProviders = settings.metadataGeneration.providers.map((provider) => {
    const definition = settings.providerDefinitions?.find((entry) => {
      const reference = entry.accountId
        ? `installation-account/${entry.accountId}`
        : entry.bindings[serverId];
      return reference === provider.provider;
    });
    const providerExcluded =
      definition !== undefined &&
      (definition.policy.enabled === false || exclusions?.providerIds?.includes(definition.id));
    const excluded =
      providerExcluded || exclusions?.metadataProviderIds.includes(provider.provider);
    const availableId = localInstallationProvider(provider.provider, effectiveProviders);
    // An excluded account can be disabled or physically removed. Its stable catalog
    // binding still identifies the private metadata options to retain for recovery.
    const localId = excluded ? (definition?.bindings[serverId] ?? availableId) : availableId;
    return { provider, localId, excluded };
  });
  const retainedProviders = metadataProviders.flatMap(({ provider, localId, excluded }) => {
    if (!excluded) return [];
    const choices = localProviders.filter((entry) => entry.provider === localId);
    const local =
      choices.find(
        (entry) =>
          entry.model === provider.model && entry.thinkingOptionId === provider.thinkingOptionId,
      ) ?? choices[0];
    return local ? [local] : [];
  });
  const availableProfiles = settings.terminalProfiles.filter(
    (profile) => !exclusions?.terminalProfileIds.includes(profile.id),
  );
  const terminalProfiles = availableProfiles.map((profile) => {
    const local = localTerminals.find((entry) => entry.id === profile.id);
    const projected = Object.assign({}, local, profile);
    if (profile.args === undefined) delete projected.args;
    if (profile.icon === undefined) delete projected.icon;
    return projected;
  });
  const availableProviders = metadataProviders.filter((entry) => !entry.excluded);
  const providers = availableProviders.map(({ provider, localId }) => {
    if (localId === null) throw new InstallationAccountBindingUnavailable(provider.provider);
    const localChoices = localProviders.filter((entry) => entry.provider === localId);
    const local =
      localChoices.find(
        (entry) =>
          entry.model === provider.model && entry.thinkingOptionId === provider.thinkingOptionId,
      ) ?? localChoices[0];
    const projected = Object.assign({}, local, provider, { provider: localId });
    if (provider.model === undefined) delete projected.model;
    if (provider.thinkingOptionId === undefined) delete projected.thinkingOptionId;
    return projected;
  });
  return structuredClone({
    ...(settings.browserTools
      ? { browserTools: { enabled: settings.browserTools.enabled && !exclusions?.browserTools } }
      : {}),
    ...(projectedDefinitions
      ? {
          installationProviderPolicy: {
            definitions: daemonDefinitions(projectedDefinitions, localConfig),
            excludedIds: exclusions?.providerIds ?? [],
          },
        }
      : {}),
    ...(settings.skills ? { skills: settings.skills } : {}),
    // Only daemons that keep a copy report the key; older ones would drop it on every pass.
    ...(localConfig.installationProjectPolicies !== undefined
      ? { installationProjectPolicies: localProjectPolicies(settings, serverId) }
      : {}),
    // Same capability rule: daemons that know the setting always report the key.
    ...(localConfig.installationPrimaryConnection !== undefined
      ? {
          installationPrimaryConnection: localPrimaryConnection(settings, serverId),
          // Tells the daemon this coordinator owns the choice, so it stops using the earlier
          // first-usable launch rule. Older coordinators never send it.
          installationPrimaryConnectionSupported: true,
          // Same capability rule: only daemons that support Automatic report the key.
          ...(automaticAware(localConfig) ? { installationPrimaryConnectionAutomatic: true } : {}),
        }
      : {}),
    // Same capability rule: daemons that store the owner's time zone always report the key.
    ...projectTimeZone(settings, localConfig),
    ...projectAccountOrderMoves(settings, localConfig),
    ...projectPaidUsage(settings, localConfig, serverId),
    expectedInstallationResourceRevision: installationResourceRevision(localConfig),
    installationResourceBindings: {
      terminalProfiles: retainedTerminals,
      metadataProviders: retainedProviders,
    },
    mcp: settings.mcp,
    appendSystemPrompt: composeEnvironmentSystemPrompt(
      settings.appendSystemPrompt,
      installationInstructions,
    ),
    autoArchiveAfterMerge: settings.autoArchiveAfterMerge,
    enableTerminalAgentHooks: settings.enableTerminalAgentHooks,
    metadataGeneration: Object.assign({}, localConfig.metadataGeneration, { providers }),
    pluginsEnabled: settings.pluginsEnabled,
    terminalProfiles,
  });
}
