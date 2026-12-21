import type { QueryClient } from "@tanstack/react-query";
import type { ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import type { InstallationProfilesSnapshot } from "@getpaseo/protocol/execution-installation";
import type { AgentProfile, MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { resolveProfileReference } from "@getpaseo/protocol/profile-library-migration";
import {
  canonicalizeProfileId,
  findMatchingProfilesInConfig,
} from "@getpaseo/protocol/provider-preferences";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { readExecutionInstallation } from "@/execution-installation/policy";
import { requestProfileLibrary } from "@/execution-installation/profile-library-request";
import { useSessionStore } from "@/stores/session-store";
import {
  assertProfileNodeAccessSupported,
  PROFILE_NODE_ACCESS_UNVERIFIED_MESSAGE,
  profileRequiresNodeAccessEnforcement,
  supportsAgentProfileNodeAccess,
} from "./capabilities";

export interface ProfileLaunchGuardClient {
  getDaemonConfig?: () => Promise<{ config: MutableDaemonConfig }>;
  supportsAgentProfileNodeAccess?: () => boolean;
}

/**
 * Overlays live coordinator provider groups & revision onto an installation-bound daemon config
 * so local legacy aliases materialize against the newest admitted coordinator policy.
 */
function mergeCoordinatorProjection(
  config: MutableDaemonConfig | undefined,
  snapshot: InstallationProfilesSnapshot | undefined,
): MutableDaemonConfig | undefined {
  if (!config || !snapshot || !config.sharedProviderPreferences?.installation) return config;
  return {
    ...config,
    sharedProviderPreferences: {
      ...config.sharedProviderPreferences,
      revision: Math.max(config.sharedProviderPreferences.revision, snapshot.revision),
      providers: snapshot.providers,
      installation: {
        ...config.sharedProviderPreferences.installation,
        revision: Math.max(
          config.sharedProviderPreferences.installation.revision,
          snapshot.revision,
        ),
      },
    },
  };
}

function resolveMatchesForProfileId(
  id: string,
  config: MutableDaemonConfig | undefined,
  library: ProfileLibrary | undefined,
): AgentProfile[] {
  const matches = findMatchingProfilesInConfig(id, config);
  if (!library) return matches;
  const providers = config?.providers ?? {};
  const lookupIds = [id];
  if (config) {
    const canonical = canonicalizeProfileId(id, config);
    if (canonical && canonical !== id) lookupIds.push(canonical);
  }
  for (const candidateId of lookupIds) {
    const fromLibrary = resolveProfileReference(library, candidateId, providers);
    if (!fromLibrary) continue;
    matches.push(fromLibrary);
    if (fromLibrary.id !== candidateId) {
      matches.push(...findMatchingProfilesInConfig(fromLibrary.id, config));
    }
  }
  return matches;
}

function readCachedProfileSnapshot(
  queryClient: QueryClient | undefined,
): InstallationProfilesSnapshot | undefined {
  if (!queryClient) return undefined;
  const installationId = readExecutionInstallation()?.installationId;
  if (!installationId) return undefined;
  return queryClient.getQueryData<InstallationProfilesSnapshot>([
    "installation-profile-library",
    installationId,
  ]);
}

function resolveClientNodeAccessSupport(
  activeClient: ProfileLaunchGuardClient | null | undefined,
  serverId: string,
): boolean {
  // Always trust the current client's explicit capability method over a potentially stale
  // sessionStore snapshot retained across reconnects.
  if (typeof activeClient?.supportsAgentProfileNodeAccess === "function") {
    return activeClient.supportsAgentProfileNodeAccess() === true;
  }
  const session = serverId ? useSessionStore.getState().sessions[serverId] : undefined;
  return supportsAgentProfileNodeAccess(session?.serverInfo?.features);
}

async function fetchInstallationSnapshot(input: {
  installationId: string | undefined;
  queryClient?: QueryClient;
  readInstallationProfiles?: () => Promise<InstallationProfilesSnapshot>;
}): Promise<{ snapshot: InstallationProfilesSnapshot | undefined; failed: boolean }> {
  const reader =
    input.readInstallationProfiles ??
    (input.installationId ? () => requestProfileLibrary() : undefined);
  if (!reader) return { snapshot: undefined, failed: true };
  try {
    const snapshot = await reader();
    if (input.installationId) {
      input.queryClient?.setQueryData(
        ["installation-profile-library", input.installationId],
        snapshot,
      );
    }
    return { snapshot, failed: false };
  } catch {
    return { snapshot: undefined, failed: true };
  }
}

async function refreshProfileSources(input: {
  serverId: string;
  queryClient?: QueryClient;
  activeClient: ProfileLaunchGuardClient | null | undefined;
  cachedConfig: MutableDaemonConfig | undefined;
  cachedSnapshot: InstallationProfilesSnapshot | undefined;
  readInstallationProfiles?: () => Promise<InstallationProfilesSnapshot>;
}): Promise<{
  config: MutableDaemonConfig | undefined;
  library: ProfileLibrary | undefined;
  refreshFailed: boolean;
}> {
  let config = input.cachedConfig;
  let snapshot = input.cachedSnapshot;
  let refreshFailed = false;
  if (typeof input.activeClient?.getDaemonConfig === "function") {
    try {
      const response = await input.activeClient.getDaemonConfig();
      config = response.config;
      if (input.serverId) {
        input.queryClient?.setQueryData(daemonConfigQueryKey(input.serverId), config);
      }
    } catch {
      refreshFailed = true;
    }
  } else {
    // Cannot confirm the destination's live profile policy without a config refresh method.
    refreshFailed = true;
  }

  const webInstallation = readExecutionInstallation();
  const installationBinding = config?.sharedProviderPreferences?.installation;
  const matchingWebInstallation =
    webInstallation &&
    (!installationBinding || webInstallation.installationId === installationBinding.installationId)
      ? webInstallation
      : null;
  const needsCoordinatorSnapshot = Boolean(
    installationBinding || matchingWebInstallation || input.readInstallationProfiles,
  );
  if (needsCoordinatorSnapshot) {
    const fetched = await fetchInstallationSnapshot({
      installationId: matchingWebInstallation?.installationId,
      queryClient: input.queryClient,
      readInstallationProfiles: input.readInstallationProfiles,
    });
    if (fetched.failed || !fetched.snapshot) {
      refreshFailed = true;
    } else {
      snapshot = fetched.snapshot;
      if (installationBinding && snapshot.revision < installationBinding.revision) {
        refreshFailed = true;
      }
    }
  }

  const effectiveConfig = mergeCoordinatorProjection(config, snapshot);
  return {
    config: effectiveConfig,
    library: snapshot?.profileLibrary,
    refreshFailed,
  };
}

/**
 * Fails closed before dispatching a create, switch, successor, or recorded-context recovery
 * request when a destination daemon does not advertise `server_info.features.agentProfileNodeAccess`.
 *
 * Refreshes definitions from the current destination client and (for installation-bound
 * destinations) the live coordinator snapshot, overlays coordinator provider groups and revision
 * onto local legacy aliases, validates the actual outgoing `profileId`, and refuses unresolved,
 * stale, or unverifiable profile references.
 */
export async function assertDestinationProfileLaunchSupported(input: {
  serverId: string;
  profileId: string | undefined;
  alternateProfileId?: string | undefined;
  queryClient?: QueryClient;
  client?: ProfileLaunchGuardClient | null;
  knownProfile?: Pick<AgentProfile, "nodeAccess"> | null;
  readInstallationProfiles?: () => Promise<InstallationProfilesSnapshot>;
}): Promise<void> {
  const {
    serverId,
    profileId,
    alternateProfileId,
    queryClient,
    client,
    knownProfile,
    readInstallationProfiles,
  } = input;
  if (!profileId && !knownProfile) return;

  const session = serverId ? useSessionStore.getState().sessions[serverId] : undefined;
  const activeClient = client ?? session?.client ?? null;
  if (resolveClientNodeAccessSupport(activeClient, serverId)) return;

  if (knownProfile && profileRequiresNodeAccessEnforcement(knownProfile)) {
    assertProfileNodeAccessSupported(knownProfile, false);
  }
  if (!profileId) return;

  const cachedConfig = serverId
    ? queryClient?.getQueryData<MutableDaemonConfig>(daemonConfigQueryKey(serverId))
    : undefined;
  const cachedSnapshot = readCachedProfileSnapshot(queryClient);
  const refreshed = await refreshProfileSources({
    serverId,
    queryClient,
    activeClient,
    cachedConfig,
    cachedSnapshot,
    readInstallationProfiles,
  });

  const outgoingMatches = resolveMatchesForProfileId(
    profileId,
    refreshed.config,
    refreshed.library,
  );
  const alternateMatches =
    alternateProfileId && alternateProfileId !== profileId
      ? resolveMatchesForProfileId(alternateProfileId, refreshed.config, refreshed.library)
      : [];

  const restricted = [...outgoingMatches, ...alternateMatches].find((entry) =>
    profileRequiresNodeAccessEnforcement(entry),
  );
  if (restricted) {
    assertProfileNodeAccessSupported(restricted, false);
  }

  // The actual outgoing profileId MUST resolve against live refreshed evidence.
  if (refreshed.refreshFailed || outgoingMatches.length === 0) {
    throw new Error(PROFILE_NODE_ACCESS_UNVERIFIED_MESSAGE);
  }
}

export async function assertDraftProfileLaunchSupported(input: {
  serverId: string;
  profileId: string | undefined;
  queryClient?: QueryClient;
  client?: ProfileLaunchGuardClient | null;
  readInstallationProfiles?: () => Promise<InstallationProfilesSnapshot>;
}): Promise<void> {
  await assertDestinationProfileLaunchSupported(input);
}

/**
 * Guards a draft dispatch against the EXACT client that will send the request, re-checking
 * once if a reconnect replaces the client while async profile verification is in flight.
 */
export async function guardDraftClientBeforeDispatch<
  TClient extends ProfileLaunchGuardClient,
>(input: {
  serverId: string;
  profileId: string | undefined;
  queryClient?: QueryClient;
  resolveClient: () => TClient | null;
  disconnectedMessage: string;
  readInstallationProfiles?: () => Promise<InstallationProfilesSnapshot>;
}): Promise<TClient> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const sendingClient = input.resolveClient();
    if (!sendingClient) {
      throw new Error(input.disconnectedMessage);
    }
    if (input.profileId) {
      await assertDraftProfileLaunchSupported({
        serverId: input.serverId,
        profileId: input.profileId,
        queryClient: input.queryClient,
        client: sendingClient,
        readInstallationProfiles: input.readInstallationProfiles,
      });
    }
    if (input.resolveClient() === sendingClient) {
      return sendingClient;
    }
  }
  throw new Error(input.disconnectedMessage);
}
