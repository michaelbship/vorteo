import { useOwnerAccess } from "@/execution-installation/owner-access";
import {
  readExecutionInstallation,
  findInstallationEnvironment,
} from "@/execution-installation/policy";
import {
  claudeFullSignInAvailable,
  claudeProviderConnectsToInstallation,
  claudeSetupRequest,
  claudeUpgradeAvailable,
  claudeUpgradeRequest,
} from "./claude-setup-login";
import {
  codexAccountUsesInstallationSignIn,
  codexInstallationRequest,
  codexInstallationSignInAvailable,
} from "./codex-installation-login";
import {
  antigravityAccountUsesInstallationSignIn,
  antigravityInstallationRequest,
  antigravityInstallationSignInAvailable,
} from "./antigravity-installation-login";
import { useCallback, useEffect, useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  ProviderAccountMetadata,
  ProviderLoginState,
} from "@getpaseo/protocol/provider-login";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useForceProviderUsageRefresh } from "./use-provider-usage";

export function useOwnerAllowed(serverId?: string | null) {
  const { status } = useOwnerAccess();
  const localConnection =
    serverId !== undefined &&
    findInstallationEnvironment(readExecutionInstallation(), serverId ?? "") === null;
  return localConnection || status === "unlocked" || status === "none";
}

/**
 * Whether this account signs in once for the installation through the coordinator. Claude always
 * does inside an installation. Codex and managed Antigravity accounts do when the coordinator
 * runs Host-owned sign-in and, given a `providerId`, the installation created that account;
 * unlinked default accounts keep their machine-local CLI sign-in.
 */
function resolveSharedInstallationProvider(provider: string): SharedInstallationProvider {
  if (provider === "claude") return "claude";
  if (provider === "antigravity") return "antigravity";
  return "codex";
}

function installationConnectionQueryPrefix(provider: string): string {
  if (provider === "claude") return "claude-setup-connection";
  if (provider === "antigravity") return "antigravity-installation-connection";
  return "codex-installation-connection";
}

function resolveSharedSignInDecision(input: {
  inInstallation: boolean;
  provider: string;
  providerId?: string;
  codexAvailable: boolean | undefined;
  codexAccountShared: boolean | undefined;
  antigravityAvailable: boolean | undefined;
  antigravityAccountShared: boolean | undefined;
}): boolean {
  if (!input.inInstallation) return false;
  if (input.provider === "claude") return true;
  if (input.provider === "codex") {
    return input.codexAvailable === true && input.codexAccountShared !== false;
  }
  if (input.provider === "antigravity") {
    if (input.providerId === "antigravity") return false;
    return input.antigravityAvailable === true && input.antigravityAccountShared !== false;
  }
  return false;
}

export function useSharedInstallationSignInStatus(
  serverId: string | null,
  provider: string,
  providerId?: string,
  _accounts?: ProviderAccountMetadata,
): { shared: boolean; pending: boolean } {
  const ownerAllowed = useOwnerAllowed(serverId);
  const installation = readExecutionInstallation();
  const inInstallation = Boolean(
    installation?.environments.some((environment) => environment.serverId === serverId),
  );
  const hasAccountId = Boolean(serverId && providerId);
  const codex = useFetchQuery({
    queryKey: ["codex-installation-sign-in", installation?.installationId],
    queryFn: codexInstallationSignInAvailable,
    enabled: ownerAllowed && inInstallation && provider === "codex",
    staleTimeMs: 60_000,
    dataShape: "value",
    retry: false,
  });
  const codexAccount = useFetchQuery({
    queryKey: ["codex-installation-account", installation?.installationId, serverId, providerId],
    queryFn: () => codexAccountUsesInstallationSignIn(serverId!, providerId!),
    enabled: ownerAllowed && codex.data === true && hasAccountId,
    staleTimeMs: 60_000,
    dataShape: "value",
    retry: false,
  });
  const antigravityProbeEnabled =
    ownerAllowed && inInstallation && provider === "antigravity" && providerId !== "antigravity";
  const antigravity = useFetchQuery({
    queryKey: ["antigravity-installation-sign-in", installation?.installationId],
    queryFn: antigravityInstallationSignInAvailable,
    enabled: antigravityProbeEnabled,
    staleTimeMs: 60_000,
    dataShape: "value",
    retry: false,
  });
  const antigravityAccount = useFetchQuery({
    queryKey: [
      "antigravity-installation-account",
      installation?.installationId,
      serverId,
      providerId,
    ],
    queryFn: () => antigravityAccountUsesInstallationSignIn(serverId!, providerId!),
    enabled: antigravityProbeEnabled && antigravity.data === true && hasAccountId,
    staleTimeMs: 60_000,
    dataShape: "value",
    retry: false,
  });
  const shared = resolveSharedSignInDecision({
    inInstallation,
    provider,
    providerId,
    codexAvailable: codex.data,
    codexAccountShared: codexAccount.data,
    antigravityAvailable: antigravity.data,
    antigravityAccountShared: antigravityAccount.data,
  });
  const pending = antigravityProbeEnabled && antigravity.data === undefined && !antigravity.isError;
  return { shared, pending };
}

export function useSharedInstallationSignIn(
  serverId: string | null,
  provider: string,
  providerId?: string,
  accounts?: ProviderAccountMetadata,
): boolean {
  return useSharedInstallationSignInStatus(serverId, provider, providerId, accounts).shared;
}

/**
 * Whether connect-once is on for each provider: the coordinator runs Host-owned Claude refresh
 * (`claudeHostRefresh`), Host-owned Codex sign-in (`codexHostRefresh`), or Host-owned Antigravity
 * sign-in (`antigravityHostRefresh !== false`). Undefined while the coordinator has not answered.
 */
export function useInstallationConnectOnce(enabled: boolean): {
  claude: boolean | undefined;
  codex: boolean | undefined;
  antigravity: boolean | undefined;
} {
  const ownerAllowed = useOwnerAllowed();
  const installation = readExecutionInstallation();
  const active = ownerAllowed && enabled && installation !== null;
  const claude = useFetchQuery({
    queryKey: ["claude-full-sign-in", installation?.installationId],
    queryFn: claudeFullSignInAvailable,
    enabled: active,
    staleTimeMs: 60_000,
    dataShape: "value",
    retry: false,
  });
  const codex = useFetchQuery({
    queryKey: ["codex-installation-sign-in", installation?.installationId],
    queryFn: codexInstallationSignInAvailable,
    enabled: active,
    staleTimeMs: 60_000,
    dataShape: "value",
    retry: false,
  });
  const antigravity = useFetchQuery({
    queryKey: ["antigravity-installation-sign-in", installation?.installationId],
    queryFn: antigravityInstallationSignInAvailable,
    enabled: active,
    staleTimeMs: 60_000,
    dataShape: "value",
    retry: false,
  });
  return {
    claude: claude.isError ? false : claude.data,
    codex: codex.isError ? false : codex.data,
    antigravity: antigravity.isError ? false : antigravity.data,
  };
}

/**
 * Whether a shared setup-token Claude account can be upgraded to full sign-in in place. False
 * until the coordinator confirms that it and every environment's daemon support the upgrade.
 */
export function useClaudeSignInUpgradeAvailable(serverId: string | null, providerId: string) {
  const ownerAllowed = useOwnerAllowed(serverId);
  const installation = readExecutionInstallation();
  const shared = useSharedInstallationSignIn(serverId, "claude");
  const query = useFetchQuery({
    queryKey: claudeUpgradeAvailabilityKey(installation?.installationId, serverId, providerId),
    queryFn: () => claudeUpgradeAvailable(serverId!, providerId),
    enabled: ownerAllowed && shared,
    staleTimeMs: 60_000,
    dataShape: "value",
    retry: false,
  });
  return query.data === true;
}

function claudeUpgradeAvailabilityKey(
  installationId: string | undefined,
  serverId: string | null,
  providerId: string,
) {
  return ["claude-sign-in-upgrade", installationId, serverId, providerId];
}

/** "upgrade" runs a setup-token Claude account's in-place upgrade to full sign-in. */
export type ProviderLoginFlow = "connect" | "upgrade";
type SharedInstallationProvider = "claude" | "codex" | "antigravity";

async function installationLogin(
  provider: SharedInstallationProvider,
  flow: ProviderLoginFlow,
  serverId: string,
  providerId: string,
  operation: "read" | "start" | "cancel" | "sign-out",
  attempt?: { attemptId: string },
): Promise<ProviderLoginState> {
  if (flow === "upgrade") {
    if (operation === "sign-out") throw new Error("An upgrade has no sign-out.");
    return claudeUpgradeRequest(serverId, providerId, operation, attempt);
  }
  return (await installationRequest(provider, serverId, providerId, operation, attempt)).login;
}

function installationRequest(
  provider: SharedInstallationProvider,
  serverId: string,
  providerId: string,
  operation: "read" | "start" | "cancel" | "sign-out",
  attempt?: { attemptId: string },
) {
  if (provider === "claude") return claudeSetupRequest(serverId, providerId, operation, attempt);
  if (provider === "antigravity")
    return antigravityInstallationRequest(serverId, providerId, operation, attempt);
  return codexInstallationRequest(serverId, providerId, operation, attempt);
}

/**
 * Whether the coordinator reports that this named Antigravity account needs a new Host sign-in.
 */
export function useAntigravityAccountNeedsSignIn(
  serverId: string | null,
  providerId: string,
): boolean {
  const ownerAllowed = useOwnerAllowed(serverId);
  const installation = readExecutionInstallation();
  const shared = useSharedInstallationSignIn(serverId, "antigravity", providerId);
  const enabled = Boolean(serverId && ownerAllowed && shared && providerId !== "antigravity");
  const connection = useFetchQuery({
    queryKey: [
      "antigravity-installation-connection",
      installation?.installationId,
      serverId,
      providerId,
    ],
    queryFn: async () =>
      (await antigravityInstallationRequest(serverId!, providerId, "read")).connection,
    enabled,
    refetchInterval: enabled ? 60_000 : false,
    staleTimeMs: 30_000,
    dataShape: "value",
    retry: false,
  });
  return enabled && connection.data?.needsSignIn === true;
}

/**
 * Whether the coordinator reports that this named Claude account needs a new sign-in, for
 * example because a failed CLI refresh erased its stored grant. Reads the owner-only connection
 * status under the same query key the sign-in panel uses, at a slower cadence, so a row can offer
 * Reconnect even while its last usage reading still looks fine.
 */
export function useClaudeAccountNeedsSignIn(serverId: string | null, providerId: string): boolean {
  const ownerAllowed = useOwnerAllowed(serverId);
  const installation = readExecutionInstallation();
  const shared = useSharedInstallationSignIn(serverId, "claude");
  const enabled = Boolean(
    serverId && ownerAllowed && shared && claudeProviderConnectsToInstallation(providerId),
  );
  const connection = useFetchQuery({
    queryKey: ["claude-setup-connection", installation?.installationId, serverId, providerId],
    queryFn: async () => (await claudeSetupRequest(serverId!, providerId, "read")).connection,
    enabled,
    refetchInterval: enabled ? 60_000 : false,
    staleTimeMs: 30_000,
    dataShape: "value",
    retry: false,
  });
  return enabled && connection.data?.needsSignIn === true;
}

interface SignInUsageRefreshInput {
  login: ProviderLoginState | undefined;
  environments: readonly { serverId: string; status: string }[] | undefined;
  serverId: string | null;
}

/**
 * Changes when a completed sign-in should show its usage: once on completion, and again when an
 * installation sign-in reaches this host, since the credential arrives after the attempt ends.
 */
export function signInUsageRefreshKey({
  login,
  environments,
  serverId,
}: SignInUsageRefreshInput): string | null {
  if (login?.status !== "succeeded") return null;
  const delivered = environments?.some(
    (environment) => environment.serverId === serverId && environment.status === "ready",
  );
  return `${login.attemptId}:${delivered ? "delivered" : "completed"}`;
}

function useLoginSynchronization({
  ownerAllowed,
  shared,
  flow,
  provider,
  sharedProvider,
  installationId,
  serverId,
  providerId,
}: {
  ownerAllowed: boolean;
  shared: boolean;
  flow: ProviderLoginFlow;
  provider: string;
  sharedProvider: SharedInstallationProvider;
  installationId: string | undefined;
  serverId: string | null;
  providerId: string;
}) {
  const synchronizing = ownerAllowed && shared && flow === "connect";
  const keyPrefix = installationConnectionQueryPrefix(provider);
  return useFetchQuery({
    queryKey: [keyPrefix, installationId, serverId, providerId],
    queryFn: async () =>
      (await installationRequest(sharedProvider, serverId!, providerId, "read")).connection,
    enabled: synchronizing,
    refetchInterval: synchronizing ? 2000 : false,
    staleTimeMs: 0,
    dataShape: "value",
    gcTime: 0,
    retry: false,
  });
}

export function useProviderLogin(
  serverId: string | null,
  providerId: string,
  provider: string = "codex",
  flow: ProviderLoginFlow = "connect",
  accounts?: ProviderAccountMetadata,
) {
  const client = useHostRuntimeClient(serverId ?? "");
  const hostConnected = useHostRuntimeIsConnected(serverId ?? "");
  const ownerAllowed = useOwnerAllowed(serverId);
  const installation = readExecutionInstallation();
  const shared = useSharedInstallationSignIn(serverId, provider, providerId, accounts);
  const sharedProvider = resolveSharedInstallationProvider(provider);
  const sharedClaude = shared && provider === "claude";
  const sharedAntigravity = shared && provider === "antigravity";
  const connected = ownerAllowed && (shared || hostConnected);
  const cache = useQueryClient();
  const key = useMemo(
    () =>
      flow === "upgrade"
        ? ["providerLogin", serverId, providerId, flow]
        : ["providerLogin", serverId, providerId],
    [serverId, providerId, flow],
  );
  const refreshUsage = useForceProviderUsageRefresh(serverId);
  const action = useMutation({
    gcTime: 0,
    mutationFn: async (operation: "start" | "cancel" | "sign-out" | { code: string }) => {
      if ((!client && !shared) || !connected)
        throw new Error("Reconnect to the host and try again.");
      await cache.cancelQueries({ queryKey: key });
      if (operation === "sign-out") {
        if (!shared) throw new Error("Installation subscription connection required.");
        return installationLogin(sharedProvider, flow, serverId!, providerId, "sign-out");
      }
      if (operation === "start") {
        if (shared) return installationLogin(sharedProvider, flow, serverId!, providerId, "start");
        return (await client!.startProviderLogin(providerId)).state;
      }
      const state = cache.getQueryData<ProviderLoginState>(key);
      if (!state || state.status === "idle")
        throw new Error("Refresh the sign-in status and try again.");
      if (sharedClaude && typeof operation === "object") {
        const submission = { attemptId: state.attemptId, code: operation.code };
        if (flow === "upgrade")
          return claudeUpgradeRequest(serverId!, providerId, "submit", submission);
        return (await claudeSetupRequest(serverId!, providerId, "submit", submission)).login;
      }
      if (sharedAntigravity && typeof operation === "object") {
        const submission = { attemptId: state.attemptId, code: operation.code };
        return (await antigravityInstallationRequest(serverId!, providerId, "submit", submission))
          .login;
      }
      if (shared && typeof operation === "object")
        throw new Error("Codex sign-in uses a device code and takes no pasted code.");
      if (shared)
        return installationLogin(sharedProvider, flow, serverId!, providerId, "cancel", {
          attemptId: state.attemptId,
        });
      if (typeof operation === "object")
        return (await client!.submitProviderLoginCode(providerId, state.attemptId, operation.code))
          .state;
      return (await client!.cancelProviderLogin(providerId, state.attemptId)).state;
    },
    onSuccess: async (state, operation) => {
      cache.setQueryData(key, state);
      if ((sharedClaude || sharedAntigravity) && operation === "sign-out") await refreshUsage();
    },
  });
  const enabled = Boolean((client || shared) && connected && !action.isPending);
  const query = useFetchQuery({
    queryKey: key,
    queryFn: async () => {
      if (shared) return installationLogin(sharedProvider, flow, serverId!, providerId, "read");
      if (!client) throw new Error("Host unavailable");
      return (await client.readProviderLogin(providerId)).state;
    },
    enabled,
    refetchInterval: enabled ? 2000 : false,
    staleTimeMs: 0,
    dataShape: "value",
    gcTime: 0,
    retry: false,
  });
  const synchronization = useLoginSynchronization({
    ownerAllowed,
    shared,
    flow,
    provider,
    sharedProvider,
    installationId: installation?.installationId,
    serverId,
    providerId,
  });
  const { mutate, reset } = action;
  const { refetch } = query;
  const start = useCallback(() => mutate("start"), [mutate]);
  const { mutateAsync } = action;
  const submitCode = useCallback(
    async (code: string) => {
      try {
        return await mutateAsync({ code });
      } finally {
        reset();
      }
    },
    [mutateAsync, reset],
  );
  const signOut = useCallback(() => mutate("sign-out"), [mutate]);
  const cancel = useCallback(() => mutate("cancel"), [mutate]);
  const refresh = useCallback(() => {
    reset();
    void refetch();
  }, [reset, refetch]);
  const refreshKey = signInUsageRefreshKey({
    login: query.data,
    environments: synchronization.data?.environments,
    serverId,
  });
  useEffect(() => {
    if (!refreshKey) return;
    void refreshUsage();
    void cache.invalidateQueries({ queryKey: ["providerReset", serverId, providerId] });
    // A completed upgrade is when a setup-token account starts reporting usage.
    if (flow === "upgrade")
      void cache.invalidateQueries({
        queryKey: claudeUpgradeAvailabilityKey(installation?.installationId, serverId, providerId),
      });
  }, [cache, refreshKey, refreshUsage, serverId, providerId, flow, installation?.installationId]);
  return {
    state: query.data,
    /** One sign-in for the whole installation, through the coordinator. */
    shared,
    sharedClaude,
    synchronization: synchronization.data,
    connected,
    busy: action.isPending || query.isLoading,
    actionPending: action.isPending,
    readFailed: query.isError,
    actionFailed: action.isError,
    refreshing: query.isFetching,
    start,
    cancel,
    signOut,
    submitCode,
    refresh,
  };
}
