import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { ErrorRequestHandler, Express, Response } from "express";
import type { Logger } from "pino";
import type { ProviderAccountSupport } from "@getpaseo/plugin/server/provider";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import { ProviderOverrideSchema } from "@getpaseo/protocol/provider-config";
import type { DaemonConfigStore } from "../../daemon-config-store.js";
import { createGenericAccount } from "../../../services/provider-login/create-account.js";
import { readClaudeSetupFile, writeClaudeSetupFile } from "./claude-setup-file.js";
import { secureAccountHome } from "./claude-setup-consumer.js";
import {
  ANTIGRAVITY_SIGNIN_BINDING_ROUTE,
  ANTIGRAVITY_SIGNIN_LEASE_ROUTE,
  ANTIGRAVITY_SIGNIN_PROJECTION_ROUTE,
  antigravityProjectionDigest,
  AntigravitySignInBindingRequestSchema,
  AntigravitySignInDeliveryError,
  AntigravitySignInLeaseRequestSchema,
  AntigravitySignInProjectionDeliverySchema,
  AntigravitySignInProjectionReceiptSchema,
  AntigravitySignInProjectionService,
  type AntigravitySignInBindingRequest,
} from "./antigravity-signin-delivery.js";
import { verifyAntigravityAccount } from "./antigravity-signin-host.js";
import {
  ANTIGRAVITY_SIGNIN_STATE_DIRECTORY,
  readAntigravityHostGrant,
  writeAntigravityAccessProjection,
} from "./antigravity-signin-token-file.js";
import type { ProviderRefreshLeases } from "./codex-signin-lease.js";
import {
  HostProjectionRefusal,
  projectionReceiptMatches,
  type HostProjectionReceipt,
} from "./host-owned-projection.js";

export interface AntigravitySignInConsumerOptions {
  paseoHome: string;
  store: DaemonConfigStore;
  onApplied?(providerId: string): void;
  /**
   * `agy acp` reads `antigravity-oauth-token` only once at startup and never reloads from disk.
   * When a rotated projection lands on Dev, release idle ACP runtimes for this provider (never
   * interrupting active turns) so the next turn reads the rotated token.
   */
  releaseIdleProviderSessions?(providerId: string): Promise<unknown> | unknown;
  /** Shared Host-daemon refresh lease tracker; without it the lease route refuses. */
  refreshLeases?: ProviderRefreshLeases;
  /** Resolves plugin-provided account support for `antigravity`. Fails closed when absent. */
  getProviderAccountSupport?(baseProviderId: string): ProviderAccountSupport | undefined;
  /** Post-write Dev verification hook. Defaults to `verifyAntigravityAccount`. Injected by tests. */
  verifyAccount?: (
    accountDir: string,
    expectedEmail: string | null,
  ) => Promise<{ verified: boolean; email: string | null }>;
  logger?: Logger;
}

/**
 * Mounted behind daemon bearer authentication.
 * - `/binding` (Host): returns only `{ providerId, accountDir }`, never a credential.
 * - `/lease` (Host): coordinates exclusive refresh with active Host Antigravity sessions.
 * - `/projection` (Dev): writes strict access-only `StoredToken` JSON, verifies with `agy`
 *   before committing `phase: "applied"`, and recycles idle Dev ACP runtimes on rotation.
 */
export function mountAntigravitySignInConsumer(
  app: Express,
  options: AntigravitySignInConsumerOptions,
): void {
  const parseFailure: ErrorRequestHandler = (_error, _req, res, _next) => {
    res.sendStatus(400);
  };
  app.use(ANTIGRAVITY_SIGNIN_BINDING_ROUTE, parseFailure);
  app.use(ANTIGRAVITY_SIGNIN_LEASE_ROUTE, parseFailure);
  app.use(ANTIGRAVITY_SIGNIN_PROJECTION_ROUTE, parseFailure);

  const consumers = new Map<string, AntigravitySignInProjectionService>();
  const verifyAccount = options.verifyAccount ?? verifyAntigravityAccount;

  async function authorize(
    request: AntigravitySignInBindingRequest,
  ): Promise<{ definition: InstallationProvider; excluded: boolean }> {
    const authority = await options.store.readInstallationSettingsAuthority();
    const definition = authority?.settings.providerDefinitions?.find(
      (item) => item.id === request.definitionId,
    );
    if (
      !authority ||
      !definition ||
      authority.installationId !== request.installationId ||
      authority.serverId !== request.serverId ||
      authority.revision !== request.policyRevision ||
      definition.providerType !== "antigravity" ||
      definition.bindings[request.serverId] !== request.providerId ||
      definition.accountSetup?.provider !== "generic" ||
      definition.accountSetup.baseProviderId !== "antigravity" ||
      request.providerId !== `antigravity-account-${definition.accountSetup.creationId}`
    ) {
      throw new AntigravitySignInDeliveryError();
    }
    const excluded =
      definition.removed === true ||
      definition.policy.enabled === false ||
      authority.settings.resourceExclusions[request.serverId]?.providerIds?.includes(
        definition.id,
      ) === true;
    return { definition, excluded };
  }

  /** The managed directory, which must also match the binding's local env configuration. */
  function accountHome(providerId: string): string {
    const home = join(options.paseoHome, "antigravity-accounts", providerId);
    const configured = ProviderOverrideSchema.safeParse(options.store.get().providers[providerId]);
    if (
      !configured.success ||
      configured.data.extends !== "antigravity" ||
      configured.data.env?.HOME !== home ||
      configured.data.env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE !== "1"
    ) {
      throw new AntigravitySignInDeliveryError();
    }
    return home;
  }

  function consumerFor(providerId: string, home: string): AntigravitySignInProjectionService {
    const existing = consumers.get(providerId);
    if (existing) return existing;
    const journal = join(home, ANTIGRAVITY_SIGNIN_STATE_DIRECTORY, "projection.json");
    let previousReceipt: HostProjectionReceipt | null = null;
    let wroteNewProjection = false;
    const consumer = new AntigravitySignInProjectionService({
      authorize: async (value) => {
        try {
          const current = await authorize(value);
          if (value.access && current.excluded) throw new AntigravitySignInDeliveryError();
        } catch (error) {
          if (wroteNewProjection && value.access !== null) {
            wroteNewProjection = false;
            await writeAntigravityAccessProjection(home, null).catch(() => {});
          }
          throw error;
        }
      },
      read: () => {
        wroteNewProjection = false;
        const value = readClaudeSetupFile(journal);
        previousReceipt =
          value === null ? null : AntigravitySignInProjectionReceiptSchema.parse(value);
        return previousReceipt;
      },
      persist: (receipt) => {
        if (receipt.phase === "applied") wroteNewProjection = false;
        writeClaudeSetupFile(journal, receipt);
      },
      store: async (access, delivery) => {
        const expectedEmail = delivery.expectedEmail ?? access?.email ?? null;
        const existingGrant =
          access !== null ? await readAntigravityHostGrant(home).catch(() => null) : null;
        const alreadyPresent =
          access !== null &&
          previousReceipt !== null &&
          projectionReceiptMatches(
            previousReceipt,
            delivery,
            antigravityProjectionDigest(access),
          ) &&
          existingGrant !== null;
        await writeAntigravityAccessProjection(home, access, expectedEmail);
        if (access !== null && !alreadyPresent) {
          wroteNewProjection = true;
          try {
            const check = await verifyAccount(home, expectedEmail);
            if (!check.verified) throw new AntigravitySignInDeliveryError();
          } catch (error) {
            wroteNewProjection = false;
            await writeAntigravityAccessProjection(home, null).catch(() => {});
            throw error instanceof AntigravitySignInDeliveryError
              ? error
              : new AntigravitySignInDeliveryError();
          }
        }
      },
    });
    consumers.set(providerId, consumer);
    return consumer;
  }

  /** Token-bearing validation and I/O errors never reach HTTP logs or replies. */
  function refuse(res: Response, error: unknown): void {
    res.status(409).json({
      error: "Antigravity sign-in synchronization is pending.",
      ...(error instanceof HostProjectionRefusal ? { reason: error.reason } : {}),
    });
  }

  app.post(ANTIGRAVITY_SIGNIN_BINDING_ROUTE, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    void (async () => {
      try {
        const parsed = AntigravitySignInBindingRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          res.sendStatus(400);
          return;
        }
        // Host binding stays readable even when Host use is excluded, so Host remains the refresh source.
        await authorize(parsed.data);
        const accountDir = accountHome(parsed.data.providerId);
        if (!isAbsolute(accountDir)) throw new AntigravitySignInDeliveryError();
        await mkdir(accountDir, { recursive: true, mode: 0o700 });
        secureAccountHome(accountDir);
        res.json({ providerId: parsed.data.providerId, accountDir });
      } catch (error) {
        refuse(res, error);
      }
    })();
  });

  app.post(ANTIGRAVITY_SIGNIN_LEASE_ROUTE, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    void (async () => {
      try {
        const parsed = AntigravitySignInLeaseRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          res.sendStatus(400);
          return;
        }
        const leases = options.refreshLeases;
        if (!leases) throw new AntigravitySignInDeliveryError();
        const request = parsed.data;
        if (request.operation === "release") {
          leases.release(request.providerId, request.leaseId);
          res.json({ granted: false });
          return;
        }
        await authorize(request);
        accountHome(request.providerId);
        const lease = leases.acquire(request.providerId);
        res.json(lease ? { granted: true, ...lease } : { granted: false });
      } catch (error) {
        refuse(res, error);
      }
    })();
  });

  app.post(ANTIGRAVITY_SIGNIN_PROJECTION_ROUTE, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    void (async () => {
      try {
        const parsed = AntigravitySignInProjectionDeliverySchema.safeParse(req.body);
        if (!parsed.success) {
          res.sendStatus(400);
          return;
        }
        const delivery = parsed.data;
        const { definition, excluded } = await authorize(delivery);
        if (delivery.access && excluded) throw new AntigravitySignInDeliveryError();
        if (delivery.access) {
          const accountSupport = options.getProviderAccountSupport?.("antigravity");
          if (!accountSupport) throw new AntigravitySignInDeliveryError();
          await createGenericAccount({
            paseoHome: options.paseoHome,
            store: options.store,
            baseProviderId: "antigravity",
            creationId: definition.accountSetup!.creationId,
            name: definition.policy.label ?? "Antigravity",
            options:
              definition.accountSetup?.provider === "generic"
                ? definition.accountSetup.options
                : undefined,
            accountSupport,
          });
        }
        const home = join(options.paseoHome, "antigravity-accounts", delivery.providerId);
        await mkdir(home, { recursive: true, mode: 0o700 });
        secureAccountHome(home);
        if (delivery.access) accountHome(delivery.providerId);
        const { receipt, changed } = await consumerFor(delivery.providerId, home).applyWithResult(
          delivery,
        );
        if (changed) {
          options.onApplied?.(delivery.providerId);
          void Promise.resolve(options.releaseIdleProviderSessions?.(delivery.providerId)).catch(
            () => {
              options.logger?.warn(
                { providerId: delivery.providerId },
                "Idle Antigravity runtime recycle after token projection failed",
              );
            },
          );
        }
        res.json(receipt);
      } catch (error) {
        refuse(res, error);
      }
    })();
  });
}
