import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import pino from "pino";
import {
  ProviderLoginRefusal,
  ProviderLoginService,
} from "../../../services/provider-login/service.js";
import { requireEnvironmentDaemon, type InstallationConfig } from "../config.js";
import { connectInstallationDaemon, createInstallationRegistrationAdmission } from "../daemon.js";
import type { InstallationSettingsService } from "../settings/service.js";
import { readClaudeSetupFile, writeClaudeSetupFile } from "./claude-setup-file.js";
import {
  ANTIGRAVITY_SIGNIN_BINDING_ROUTE,
  ANTIGRAVITY_SIGNIN_LEASE_ROUTE,
  ANTIGRAVITY_SIGNIN_PROJECTION_ROUTE,
  AntigravitySignInBindingResponseSchema,
  AntigravitySignInDeliveryError,
  AntigravitySignInLeaseResponseSchema,
  AntigravitySignInProjectionReceiptSchema,
  AntigravitySignInRefused,
  antigravityRefusalReason,
  type AntigravitySignInProjectionDelivery,
} from "./antigravity-signin-delivery.js";
import {
  ANTIGRAVITY_START_FAILURE,
  createAntigravityHostCli,
  type AntigravityHostCli,
} from "./antigravity-signin-host.js";
import { AntigravitySignInRefresher } from "./antigravity-signin-refresher.js";
import { readAntigravityHostGrant } from "./antigravity-signin-token-file.js";
import {
  HostRefreshSkipped,
  type HostRefreshEvent,
  type HostRefreshPolicy,
} from "./host-owned-refresher.js";

const logger = pino({ name: "vorteo-installation" });

/** A Host refresh stops this long before its 30s Host lease expires. */
const LEASE_MARGIN_MS = 5_000;

interface DaemonFeatures {
  installationSettingsAuthority?: boolean;
  antigravityInstallationSignIn?: boolean;
}

interface RuntimeOverrides {
  daemonFeatures?: (kind: "host" | "container") => Promise<DaemonFeatures | undefined>;
  cli?: AntigravityHostCli;
  readGrant?: typeof readAntigravityHostGrant;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (event: HostRefreshEvent) => void;
}

interface HostBinding {
  request: {
    installationId: string;
    serverId: string;
    definitionId: string;
    providerId: string;
    policyRevision: number;
  };
  accountDir: string;
}

/**
 * Owner-only coordinator service that connects a shared managed Antigravity account once for the
 * whole installation. Host keeps the sole `refresh_token` inside its verified managed account
 * directory; Dev receives strict access-only `StoredToken` projections verified via `agy`.
 * Works seamlessly on Docker-free Host-only (#1003) installations (`targets: []`).
 */
export function createAntigravitySignInRuntime(
  config: InstallationConfig,
  settings: InstallationSettingsService,
  assertRegistrationReadiness?: (target: "host" | "container-daemon") => void,
  overrides: RuntimeOverrides = {},
) {
  const assertReady = createInstallationRegistrationAdmission(config, assertRegistrationReadiness);
  const configuration = structuredClone(config);
  const file = join(config.stateDir, "antigravity-signin", "state.json");
  const diagnosticsFile = join(config.stateDir, "antigravity-signin", "diagnostics.json");
  const cli = overrides.cli ?? createAntigravityHostCli();
  const readGrant = overrides.readGrant ?? readAntigravityHostGrant;
  const request = overrides.fetch ?? fetch;
  const now = overrides.now ?? Date.now;
  const host = config.public.environments.find((environment) => environment.kind === "host");
  if (!host) throw new AntigravitySignInDeliveryError();

  const daemonFeatures =
    overrides.daemonFeatures ??
    (async (kind: "host" | "container") => {
      const client = await connectInstallationDaemon(config, kind);
      try {
        return client.getLastServerInfoMessage()?.features;
      } finally {
        await client.close();
      }
    });

  /** Every daemon in the installation must advertise Antigravity installation sign-in support. */
  async function assertSupported(): Promise<void> {
    for (const environment of config.public.environments) {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const features = await daemonFeatures(environment.kind);
      if (
        features?.installationSettingsAuthority !== true ||
        features.antigravityInstallationSignIn !== true
      ) {
        throw new AntigravitySignInDeliveryError();
      }
    }
  }

  /** Admits only managed generic Antigravity definitions; never touches unlinked default `antigravity`. */
  function definition(definitionId: string) {
    const snapshot = settings.snapshot();
    const selected = snapshot.settings?.providerDefinitions?.find(
      (item) => item.id === definitionId,
    );
    if (
      !selected ||
      snapshot.conflicts ||
      selected.providerType !== "antigravity" ||
      selected.accountSetup?.provider !== "generic" ||
      selected.accountSetup.baseProviderId !== "antigravity"
    ) {
      throw new AntigravitySignInDeliveryError();
    }
    return {
      snapshot,
      selected,
      providerId: `antigravity-account-${selected.accountSetup.creationId}`,
    };
  }

  function excludedOn(
    selected: ReturnType<typeof definition>["selected"],
    serverId: string,
  ): boolean {
    return (
      selected.removed === true ||
      selected.policy.enabled === false ||
      Boolean(
        settings
          .snapshot()
          .settings?.resourceExclusions[serverId]?.providerIds?.includes(selected.id),
      )
    );
  }

  function policy(definitionId: string): HostRefreshPolicy {
    const { snapshot, selected } = definition(definitionId);
    const removed = selected.removed === true;
    return {
      revision: snapshot.revision,
      removed,
      hostEnabled: !excludedOn(selected, host!.serverId),
      targets: config.public.environments
        .filter((environment) => environment.kind === "container")
        .filter((environment) => Object.hasOwn(selected.bindings, environment.serverId))
        .map((environment) => ({
          serverId: environment.serverId,
          providerId: selected.bindings[environment.serverId]!,
          excluded: excludedOn(selected, environment.serverId),
        })),
    };
  }

  async function send(target: "host" | "container", route: string, body: unknown) {
    if (!isDeepStrictEqual(config, configuration)) throw new AntigravitySignInDeliveryError();
    const daemon = requireEnvironmentDaemon(config, target);
    return request(`http://${daemon.endpoint}${route}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${daemon.password}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function post(target: "host" | "container", route: string, body: unknown) {
    const response = await send(target, route, body);
    if (response.status === 409) {
      throw new AntigravitySignInRefused(
        antigravityRefusalReason(await response.json().catch(() => null)),
      );
    }
    if (!response.ok) throw new AntigravitySignInDeliveryError();
    return response.json();
  }

  const homes = new Map<string, { revision: number; binding: HostBinding }>();
  async function hostBinding(definitionId: string): Promise<HostBinding> {
    const { snapshot, selected, providerId } = definition(definitionId);
    const cached = homes.get(definitionId);
    if (cached?.revision === snapshot.revision) return cached.binding;
    if (selected.bindings[host!.serverId] !== providerId)
      throw new AntigravitySignInDeliveryError();
    assertReady("host");
    const requestBody: HostBinding["request"] = {
      installationId: config.public.installationId,
      serverId: host!.serverId,
      definitionId,
      providerId,
      policyRevision: snapshot.revision,
    };
    const response = AntigravitySignInBindingResponseSchema.parse(
      await post("host", ANTIGRAVITY_SIGNIN_BINDING_ROUTE, requestBody),
    );
    if (
      response.providerId !== providerId ||
      definition(definitionId).snapshot.revision !== snapshot.revision
    ) {
      throw new AntigravitySignInDeliveryError();
    }
    const binding: HostBinding = { request: requestBody, accountDir: response.accountDir };
    homes.set(definitionId, { revision: snapshot.revision, binding });
    return binding;
  }

  async function hostAccountDir(definitionId: string): Promise<string> {
    return (await hostBinding(definitionId)).accountDir;
  }

  /**
   * Acquires a 30s Host daemon lease so no concurrent Host `agy` turn races with `agy`'s
   * in-place `os.WriteFile` refresh, then triggers `agy -p /usage` inside `< 5m` remaining.
   */
  /**
   * Acquires an exclusive Host refresh lease before running `agy -p /usage`.
   * Note: `ProviderRefreshLeases` holds new session starts (`holdProviderStart`) and refuses
   * while any Host session is busy; an already-loaded idle Host session starting a turn at the
   * exact instant `agy` writes in-place cannot be preempted without interrupting live sessions.
   * On any torn read, `readAntigravityHostGrant` throws `AntigravityCredentialReadError` so
   * `HostOwnedRefresher` treats it as `storage_unreadable` and retries safely.
   */
  async function hostRefresh(definitionId: string): Promise<void> {
    const binding = await hostBinding(definitionId);
    let leaseId: string | null = null;
    try {
      let lease;
      try {
        lease = AntigravitySignInLeaseResponseSchema.parse(
          await post("host", ANTIGRAVITY_SIGNIN_LEASE_ROUTE, {
            ...binding.request,
            operation: "acquire",
          }),
        );
      } catch {
        throw new HostRefreshSkipped("lease_unavailable");
      }
      if (!lease.granted) throw new HostRefreshSkipped("lease_unavailable");
      leaseId = lease.leaseId;
      const timeoutMs = lease.expiresAt - now() - LEASE_MARGIN_MS;
      if (timeoutMs <= 0) throw new HostRefreshSkipped("lease_expired");
      await cli.refresh(binding.accountDir, timeoutMs);
    } finally {
      if (leaseId) {
        await post("host", ANTIGRAVITY_SIGNIN_LEASE_ROUTE, {
          ...binding.request,
          operation: "release",
          leaseId,
        }).catch(() => {
          // The Host daemon expires the lease automatically.
        });
      }
    }
  }

  const refresher = new AntigravitySignInRefresher({
    installationId: config.public.installationId,
    read: () => readClaudeSetupFile(file) ?? [],
    persist: (state) => writeClaudeSetupFile(file, state),
    diagnostics: {
      read: () => readClaudeSetupFile(diagnosticsFile) ?? [],
      persist: (diagnostics) => writeClaudeSetupFile(diagnosticsFile, diagnostics),
    },
    policy,
    grant: async (definitionId) => await readGrant(await hostAccountDir(definitionId)),
    refresh: hostRefresh,
    log: (event) => {
      overrides.log?.(event);
      if (event.kind === "signInLost" || event.kind === "expiring") {
        logger.warn(event, "Antigravity sign-in refresh");
        return;
      }
      if (event.kind === "refresh" && event.outcome !== "refreshed") {
        logger.warn(event, "Antigravity sign-in refresh");
        return;
      }
      logger.info(
        event,
        event.kind === "refreshSkipped"
          ? "Antigravity sign-in refresh skipped"
          : "Antigravity sign-in refresh",
      );
    },
    deliver: async (delivery) => {
      const environment = config.public.environments.find(
        (item) => item.serverId === delivery.serverId,
      );
      if (environment?.kind !== "container") throw new AntigravitySignInDeliveryError();
      // Withdrawals remain permitted even while ordinary Dev work is fenced.
      if (delivery.access !== null) assertReady("container-daemon");
      const expectedEmail =
        refresher.status(delivery.definitionId).identity?.email ?? delivery.access?.email ?? null;
      const body: AntigravitySignInProjectionDelivery = {
        ...delivery,
        ...(delivery.access !== null && expectedEmail ? { expectedEmail } : {}),
      };
      return AntigravitySignInProjectionReceiptSchema.parse(
        await post("container", ANTIGRAVITY_SIGNIN_PROJECTION_ROUTE, body),
      );
    },
    now,
  });

  const verifiedIdentities = new Map<string, Awaited<ReturnType<typeof cli.identity>>>();

  const login = new ProviderLoginService({
    startFailureMessage: () => ANTIGRAVITY_START_FAILURE,
    logger,
    getClient: (definitionId) => ({
      openAccountLoginSession: async () => {
        if (definition(definitionId).selected.removed) throw new AntigravitySignInDeliveryError();
        return cli.loginSession(await hostAccountDir(definitionId));
      },
    }),
    verify: async (definitionId) => {
      const dir = await hostAccountDir(definitionId);
      const grant = await readGrant(dir);
      if (
        !grant ||
        !grant.hasRefreshToken ||
        grant.expiresAt === null ||
        grant.expiresAt <= now()
      ) {
        throw new ProviderLoginRefusal(
          "Antigravity sign-in did not save a renewable Host credential. Try signing in again.",
        );
      }
      verifiedIdentities.set(definitionId, await cli.identity(dir));
    },
    onConnected: (definitionId) => {
      void (async () => {
        const cached = verifiedIdentities.get(definitionId);
        verifiedIdentities.delete(definitionId);
        const identity =
          cached !== undefined ? cached : await cli.identity(await hostAccountDir(definitionId));
        await refresher.connected(definitionId, identity);
        await refresher.reconcile();
      })().catch(() => {});
    },
  });

  /** Ensures all environments support Antigravity sync and share the deterministic binding ID. */
  async function prepare(definitionId: string): Promise<void> {
    const { snapshot, selected, providerId } = definition(definitionId);
    if (selected.removed) throw new AntigravitySignInDeliveryError();
    if (Object.values(selected.bindings).some((bound) => bound !== providerId)) {
      throw new AntigravitySignInDeliveryError();
    }
    await assertSupported();
    const complete = config.public.environments.every(
      (environment) => selected.bindings[environment.serverId] === providerId,
    );
    if (!complete) {
      const definitions = structuredClone(snapshot.settings!.providerDefinitions!);
      definitions.find((item) => item.id === definitionId)!.bindings = Object.fromEntries(
        config.public.environments.map((environment) => [environment.serverId, providerId]),
      );
      await settings.update({
        expectedRevision: snapshot.revision,
        settings: { providerDefinitions: definitions },
      });
    }
    await settings.reconcile();
  }

  return {
    read: (definitionId: string) => {
      definition(definitionId);
      return { login: login.read(definitionId), connection: refresher.status(definitionId) };
    },
    start: async (definitionId: string) => {
      await prepare(definitionId);
      return login.start(definitionId);
    },
    submit: async (definitionId: string, attemptId: string, code: string) => {
      definition(definitionId);
      return login.submitCode(definitionId, attemptId, code);
    },
    cancel: (definitionId: string, attemptId: string) => {
      definition(definitionId);
      return login.cancel(definitionId, attemptId);
    },
    /**
     * Signs the Host account out inside the per-account refresh queue, then bumps generation and
     * withdraws Dev projections. Returns an optional non-blocking warning string.
     */
    signOut: async (definitionId: string): Promise<string | null> => {
      definition(definitionId);
      const current = login.read(definitionId);
      if (current.status !== "idle") await login.cancel(definitionId, current.attemptId);
      let warning: string | null = null;
      await refresher.exclusive(definitionId, async () => {
        try {
          await cli.logout(await hostAccountDir(definitionId));
        } catch {
          warning =
            "Antigravity sign-out did not finish on the Host. Its saved sign-in may remain in this account's directory.";
        }
      });
      await refresher.signedOut(definitionId);
      await refresher.reconcile();
      return warning;
    },
    reconcile: () => refresher.reconcile(),
    dispose: () => login.dispose(),
  };
}
export type AntigravitySignInRuntime = ReturnType<typeof createAntigravitySignInRuntime>;
