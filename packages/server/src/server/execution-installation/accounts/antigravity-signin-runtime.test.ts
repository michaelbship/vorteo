import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import pino from "pino";
import type { ProviderAccountSupport } from "@getpaseo/plugin/server/provider";
import type { InstallationSettings } from "@getpaseo/protocol/installation-settings";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { DaemonConfigStore } from "../../daemon-config-store.js";
import type { InstallationConfig } from "../config.js";
import { createInstallationSettings } from "../settings/runtime.js";
import { mountAntigravitySignInConsumer } from "./antigravity-signin-consumer.js";
import {
  ANTIGRAVITY_SIGNIN_BINDING_ROUTE,
  ANTIGRAVITY_SIGNIN_LEASE_ROUTE,
  ANTIGRAVITY_SIGNIN_PROJECTION_ROUTE,
  AntigravitySignInProjectionDeliverySchema,
} from "./antigravity-signin-delivery.js";
import {
  ANTIGRAVITY_REFRESH_LEAD_MS,
  needsAntigravityHostRefresh,
  parseAntigravityLoginStatusOutput,
  verifyAntigravityAccount,
  type AntigravityHostCli,
} from "./antigravity-signin-host.js";
import { mountAntigravitySignInRoutes } from "./antigravity-signin-routes.js";
import { createAntigravitySignInRuntime } from "./antigravity-signin-runtime.js";
import {
  ANTIGRAVITY_SIGNIN_STATE_DIRECTORY,
  antigravityTokenFilePath,
  readAntigravityHostGrant,
} from "./antigravity-signin-token-file.js";
import { ProviderRefreshLeases } from "./codex-signin-lease.js";
import type { ProviderLoginSession } from "../../../services/provider-login/session.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeTokenFile(accountDir: string, payload: Record<string, unknown>): string {
  const file = antigravityTokenFilePath(accountDir);
  mkdirSync(join(accountDir, ".gemini", "antigravity-cli"), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(payload, null, 2), { mode: 0o600 });
  return file;
}

function makeStoredToken(overrides: {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  email?: string | null;
  authMethod?: string;
  projectId?: string;
  region?: string;
  userTier?: string;
}) {
  return {
    token: {
      access_token: overrides.accessToken,
      token_type: "Bearer",
      ...(overrides.refreshToken !== undefined ? { refresh_token: overrides.refreshToken } : {}),
      expiry: new Date(overrides.expiresAt).toISOString(),
    },
    auth_method: overrides.authMethod ?? "consumer",
    ...(overrides.email ? { id_token_email: overrides.email } : {}),
    ...(overrides.projectId ? { project_id: overrides.projectId } : {}),
    ...(overrides.region ? { region: overrides.region } : {}),
    ...(overrides.userTier ? { user_tier: overrides.userTier } : {}),
  };
}

function makeFakeAccountSupport(): ProviderAccountSupport {
  return {
    loginMode: "oauth-code",
    buildEnv: ({ accountDir }) => ({
      HOME: accountDir,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      SSH_CONNECTION: "1 2 3 4",
      GEMINI_API_KEY: "",
      AGY_ADC_AUTH: "",
      GOOGLE_GEMINI_BASE_URL: "",
    }),
    validateEnv: (env, { accountDir }) =>
      env.HOME === accountDir && env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === "1",
    prepareDirectory: async ({ accountDir }) => {
      mkdirSync(accountDir, { recursive: true, mode: 0o700 });
    },
  };
}

async function startConsumerServer(app: express.Express) {
  return new Promise<{ endpoint: string; close: () => Promise<void> }>((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected TCP address");
      resolve({
        endpoint: `127.0.0.1:${address.port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

async function createFixture(
  options: {
    hostOnly?: boolean;
    devOffline?: boolean;
    verifyDev?: (
      accountDir: string,
      expectedEmail: string | null,
    ) => Promise<{
      verified: boolean;
      email: string | null;
    }>;
    hostActivity?: () => "busy" | "loaded" | "none";
    now?: () => number;
  } = {},
) {
  const root = makeTempDir("vorteo-agy-sync-");
  const stateDir = join(root, "coordinator-state");
  const hostHome = join(root, "host-paseo");
  const devHome = join(root, "dev-paseo");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  mkdirSync(hostHome, { recursive: true, mode: 0o700 });
  mkdirSync(devHome, { recursive: true, mode: 0o700 });

  const installationId = randomUUID();
  const creationId = randomUUID();
  const definitionId = `managed/${creationId}`;
  const providerId = `antigravity-account-${creationId}`;
  const hostServerId = "srv_host";
  const devServerId = "srv_dev";

  let revision = 1;
  let settingsData: InstallationSettings = {
    terminalProfiles: [],
    metadataProviders: [],
    providerDefinitions: [
      {
        id: definitionId,
        providerType: "antigravity",
        accountSetup: {
          provider: "generic",
          baseProviderId: "antigravity",
          creationId,
        },
        bindings: options.hostOnly
          ? { [hostServerId]: providerId }
          : { [hostServerId]: providerId, [devServerId]: providerId },
        policy: { label: "Antigravity Work", enabled: true },
      },
      {
        id: `environment/${hostServerId}/antigravity`,
        providerType: "antigravity",
        bindings: { [hostServerId]: "antigravity" },
        policy: { label: "Antigravity", enabled: true },
      },
    ],
    resourceExclusions: {},
  };

  const hostInitial = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    sharedProviderPreferences: {
      version: 1,
      revision: 1,
      providers: {},
      legacyProfiles: {},
      installation: {
        installationId,
        serverId: hostServerId,
        environment: "host",
        revision: 1,
      },
    },
  });
  const devInitial = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    sharedProviderPreferences: {
      version: 1,
      revision: 1,
      providers: {},
      legacyProfiles: {},
      installation: {
        installationId,
        serverId: devServerId,
        environment: "container",
        revision: 1,
      },
    },
  });
  const hostStore = new DaemonConfigStore(hostHome, hostInitial, undefined, {
    installationSettingsReader: {
      read: async () => ({
        installationId,
        serverId: hostServerId,
        environment: "host",
        revision,
        installationInstructions: "",
        settings: settingsData,
      }),
    },
  });
  const devStore = new DaemonConfigStore(devHome, devInitial, undefined, {
    installationSettingsReader: {
      read: async () => ({
        installationId,
        serverId: devServerId,
        environment: "container",
        revision,
        installationInstructions: "",
        settings: settingsData,
      }),
    },
  });
  const hostAccountDir = join(hostHome, "antigravity-accounts", providerId);
  mkdirSync(hostAccountDir, { recursive: true, mode: 0o700 });
  await hostStore.createProviderAccountBinding(providerId, {
    extends: "antigravity",
    label: "Antigravity Work",
    enabled: true,
    env: makeFakeAccountSupport().buildEnv({ accountDir: hostAccountDir }) as Record<
      string,
      string
    >,
  });

  const hostLeases = new ProviderRefreshLeases({
    activity: () => options.hostActivity?.() ?? "none",
    now: options.now,
  });
  const devApplied: string[] = [];
  const devRecycled: string[] = [];

  const hostApp = express();
  hostApp.use(express.json());
  mountAntigravitySignInConsumer(hostApp, {
    paseoHome: hostHome,
    store: hostStore,
    refreshLeases: hostLeases,
    getProviderAccountSupport: (base) =>
      base === "antigravity" ? makeFakeAccountSupport() : undefined,
    logger: pino({ level: "silent" }),
  });

  const devApp = express();
  devApp.use(express.json());
  let devOnline = !options.devOffline;
  devApp.use((_req, res, next) => {
    if (!devOnline) {
      res.status(503).json({ error: "offline" });
      return;
    }
    next();
  });
  mountAntigravitySignInConsumer(devApp, {
    paseoHome: devHome,
    store: devStore,
    onApplied: (id) => devApplied.push(id),
    releaseIdleProviderSessions: (id) => {
      devRecycled.push(id);
    },
    getProviderAccountSupport: (base) =>
      base === "antigravity" ? makeFakeAccountSupport() : undefined,
    verifyAccount:
      options.verifyDev ??
      (async (dir, expectedEmail) => {
        const grant = await readAntigravityHostGrant(dir);
        if (!grant) return { verified: false, email: null };
        if (
          expectedEmail &&
          grant.email &&
          grant.email.toLowerCase() !== expectedEmail.toLowerCase()
        ) {
          return { verified: false, email: grant.email };
        }
        return { verified: true, email: grant.email };
      }),
    logger: pino({ level: "silent" }),
  });

  const hostServer = await startConsumerServer(hostApp);
  const devServer = options.hostOnly ? null : await startConsumerServer(devApp);

  const config: InstallationConfig = {
    public: {
      version: 1,
      installationId,
      origin: "https://vorteo.example.test",
      environments: options.hostOnly
        ? [{ kind: "host", serverId: hostServerId, endpoint: hostServer.endpoint, useTls: false }]
        : [
            { kind: "host", serverId: hostServerId, endpoint: hostServer.endpoint, useTls: false },
            {
              kind: "container",
              serverId: devServerId,
              endpoint: devServer!.endpoint,
              useTls: false,
            },
          ],
    },
    listenPort: 4100,
    webDistDir: join(root, "web"),
    stateDir,
    ownerPasswordHash: "$2b$10$fixturehashvalue00000000000000000000000000000000000000",
    hostAgentTokenHash: "a".repeat(64),
    containerAgentTokenHash: "b".repeat(64),
    host: {
      endpoint: hostServer.endpoint,
      password: "host-daemon-password",
      launchdService: "gui/501/local.vorteo.test.host",
    },
    ...(options.hostOnly
      ? {}
      : {
          container: {
            endpoint: devServer!.endpoint,
            password: "dev-daemon-password",
          },
        }),
  };

  const settings = {
    snapshot: () => ({
      initialized: true,
      revision,
      settings: settingsData,
      conflicts: null,
      environments: [],
    }),
    update: vi.fn(async (patch: { settings: Partial<InstallationSettings> }) => {
      revision += 1;
      settingsData = { ...settingsData, ...patch.settings };
      return settings.snapshot();
    }),
    reconcile: vi.fn(async () => {}),
  } as unknown as ReturnType<typeof createInstallationSettings>;

  return {
    root,
    stateDir,
    hostHome,
    devHome,
    installationId,
    creationId,
    definitionId,
    providerId,
    hostServerId,
    devServerId,
    hostAccountDir,
    devAccountDir: join(devHome, "antigravity-accounts", providerId),
    hostStore,
    devStore,
    hostLeases,
    devApplied,
    devRecycled,
    config,
    settings,
    setDevOnline: (online: boolean) => {
      devOnline = online;
    },
    setDevExcluded: async (excluded: boolean) => {
      revision += 1;
      settingsData = {
        ...settingsData,
        resourceExclusions: excluded
          ? {
              [devServerId]: {
                providerIds: [definitionId],
                terminalProfileIds: [],
                metadataProviderIds: [],
              },
            }
          : {},
      };
    },
    close: async () => {
      await hostServer.close();
      await devServer?.close();
    },
  };
}

describe("Antigravity Host-to-Dev credential synchronization", () => {
  it("strictly rejects refreshToken and refresh_token in AntigravitySignInProjectionDeliverySchema", () => {
    const base = {
      installationId: randomUUID(),
      serverId: "srv_dev",
      definitionId: "managed/1",
      providerId: `antigravity-account-${randomUUID()}`,
      policyRevision: 1,
      generation: 1,
      rotation: 1,
      access: {
        accessToken: "synthetic-access-token",
        tokenType: "Bearer",
        expiresAt: Date.now() + 3_600_000,
        email: "owner@example.com",
      },
    };
    expect(AntigravitySignInProjectionDeliverySchema.safeParse(base).success).toBe(true);
    expect(
      AntigravitySignInProjectionDeliverySchema.safeParse({
        ...base,
        access: { ...base.access, refreshToken: "synthetic-refresh-token" },
      }).success,
    ).toBe(false);
    expect(
      AntigravitySignInProjectionDeliverySchema.safeParse({
        ...base,
        access: { ...base.access, refresh_token: "synthetic-refresh-token" },
      }).success,
    ).toBe(false);
  });

  it("enforces proactive refresh lead strictly below agy 5m earlyExpiry", () => {
    expect(ANTIGRAVITY_REFRESH_LEAD_MS).toBeLessThan(5 * 60_000);
    expect(ANTIGRAVITY_REFRESH_LEAD_MS).toBeGreaterThanOrEqual(3 * 60_000);
    const now = 1_700_000_000_000;
    const grantAt = (remainingMs: number) => ({
      accessToken: "synthetic-access-lead",
      tokenType: "Bearer",
      hasRefreshToken: true,
      expiresAt: now + remainingMs,
      email: "owner@example.com",
      authMethod: "consumer",
      projectId: null,
      region: null,
      userTier: null,
    });
    // Must NOT trigger at T-10m or T-6m (agy would silently no-op!)
    expect(needsAntigravityHostRefresh(grantAt(10 * 60_000), now)).toBe(false);
    expect(needsAntigravityHostRefresh(grantAt(6 * 60_000), now)).toBe(false);
    // MUST trigger inside the <5m window
    expect(needsAntigravityHostRefresh(grantAt(4 * 60_000), now)).toBe(true);
    // Never refreshes without a refresh token
    expect(
      needsAntigravityHostRefresh({ ...grantAt(2 * 60_000), hasRefreshToken: false }, now),
    ).toBe(false);
  });

  it("keeps Dev pending (409, phase: pending) and cleans up Dev token file when Dev verification fails", async () => {
    let verifyResult: { verified: boolean; email: string | null } = {
      verified: false,
      email: null,
    };
    const nowValue = 1_700_000_000_000;
    const fixture = await createFixture({
      verifyDev: async () => verifyResult,
      now: () => nowValue,
    });
    try {
      const syntheticAccess = "synthetic-access-mismatch";
      const syntheticRefresh = "synthetic-refresh-never-on-dev";
      writeTokenFile(
        fixture.hostAccountDir,
        makeStoredToken({
          accessToken: syntheticAccess,
          refreshToken: syntheticRefresh,
          expiresAt: nowValue + 3_600_000,
          email: "owner@example.com",
        }),
      );

      let completeLogin!: (succeeded: boolean) => void;
      const fakeSession: ProviderLoginSession = {
        scope: fixture.hostAccountDir,
        start: async (onComplete) => {
          completeLogin = onComplete;
          return {
            verificationUrl: "https://accounts.google.com/o/oauth2/auth?client_id=test",
            userCode: "",
            inputRequired: true,
          };
        },
        submitCode: async () => {
          completeLogin(true);
        },
        readAccountLabel: async () => "owner@example.com",
        cancel: async () => {},
        dispose: async () => {},
      };

      const cli: AntigravityHostCli = {
        loginSession: async () => fakeSession,
        refresh: async () => {},
        logout: async () => {},
        identity: async () => ({ email: "owner@example.com", orgId: null }),
        verify: async () => ({ verified: true, email: "owner@example.com" }),
      };

      const runtime = createAntigravitySignInRuntime(fixture.config, fixture.settings, undefined, {
        daemonFeatures: async () => ({
          installationSettingsAuthority: true,
          antigravityInstallationSignIn: true,
        }),
        cli,
        now: () => nowValue,
      });

      const started = await runtime.start(fixture.definitionId);
      expect(started.status).toBe("starting");
      await vi.waitFor(() =>
        expect(runtime.read(fixture.definitionId).login.status).toBe("waiting"),
      );
      const waiting = runtime.read(fixture.definitionId).login;
      if (waiting.status !== "waiting") throw new Error("expected waiting");
      await runtime.submit(fixture.definitionId, waiting.attemptId, "synthetic-auth-code-123");
      await vi.waitFor(() =>
        expect(runtime.read(fixture.definitionId).login.status).toBe("succeeded"),
      );
      await runtime.reconcile();

      // Logged-out Dev verification MUST leave Dev pending, journal at phase: "pending",
      // AND remove the rejected projected token file from Dev disk.
      const status1 = runtime.read(fixture.definitionId).connection;
      expect(status1.signedIn).toBe(true);
      expect(status1.environments).toEqual([{ serverId: fixture.devServerId, status: "pending" }]);
      const journalPath = join(
        fixture.devAccountDir,
        ANTIGRAVITY_SIGNIN_STATE_DIRECTORY,
        "projection.json",
      );
      expect(JSON.parse(readFileSync(journalPath, "utf8")).phase).toBe("pending");
      expect(existsSync(antigravityTokenFilePath(fixture.devAccountDir))).toBe(false);

      // Mismatched email MUST also keep Dev pending and leave no projected token file on Dev
      verifyResult = { verified: false, email: "other@example.com" };
      await runtime.reconcile();
      expect(runtime.read(fixture.definitionId).connection.environments).toEqual([
        { serverId: fixture.devServerId, status: "pending" },
      ]);
      expect(JSON.parse(readFileSync(journalPath, "utf8")).phase).toBe("pending");
      expect(existsSync(antigravityTokenFilePath(fixture.devAccountDir))).toBe(false);

      // Matching verified email transitions Dev to ready and never writes refresh_token to Dev
      verifyResult = { verified: true, email: "owner@example.com" };
      let nowLater = nowValue + 60_000;
      const runtime2 = createAntigravitySignInRuntime(fixture.config, fixture.settings, undefined, {
        daemonFeatures: async () => ({
          installationSettingsAuthority: true,
          antigravityInstallationSignIn: true,
        }),
        cli,
        now: () => nowLater,
      });
      await runtime2.reconcile();
      expect(runtime2.read(fixture.definitionId).connection.environments).toEqual([
        { serverId: fixture.devServerId, status: "ready" },
      ]);
      expect(JSON.parse(readFileSync(journalPath, "utf8")).phase).toBe("applied");

      // Torn in-place Host token write MUST be treated as storage_unreadable (keeping Dev ready
      // and needsSignIn: false) rather than falsely withdrawing Dev's projection.
      writeFileSync(
        antigravityTokenFilePath(fixture.hostAccountDir),
        '{"token":{"access_token":"synthetic-torn',
        { mode: 0o600 },
      );
      nowLater += 10 * 60_000;
      await runtime2.reconcile();
      const tornStatus = runtime2.read(fixture.definitionId).connection;
      expect(tornStatus.needsSignIn).toBe(false);
      expect(tornStatus.environments).toEqual([{ serverId: fixture.devServerId, status: "ready" }]);
      expect(existsSync(antigravityTokenFilePath(fixture.devAccountDir))).toBe(true);

      // Once Host completes writing valid JSON and retry backoff elapses, reconcile recovers cleanly.
      writeTokenFile(
        fixture.hostAccountDir,
        makeStoredToken({
          accessToken: "synthetic-access-recovered",
          refreshToken: syntheticRefresh,
          expiresAt: nowLater + 3_600_000,
          email: "owner@example.com",
        }),
      );
      nowLater += 10 * 60_000;
      await runtime2.reconcile();
      const recoveredStatus = runtime2.read(fixture.definitionId).connection;
      expect(recoveredStatus.needsSignIn).toBe(false);
      expect(recoveredStatus.environments).toEqual([
        { serverId: fixture.devServerId, status: "ready" },
      ]);
      expect(readFileSync(antigravityTokenFilePath(fixture.devAccountDir), "utf8")).toContain(
        "synthetic-access-recovered",
      );

      const devTokenRaw = readFileSync(antigravityTokenFilePath(fixture.devAccountDir), "utf8");
      expect(devTokenRaw).toContain("synthetic-access-recovered");
      expect(devTokenRaw).not.toContain(syntheticRefresh);
      expect(devTokenRaw).not.toContain("refresh_token");
      expect(fixture.devApplied).toContain(fixture.providerId);
      expect(fixture.devRecycled).toContain(fixture.providerId);

      // Secret hygiene: state.json and diagnostics.json never hold synthetic secrets
      const stateRaw = readFileSync(
        join(fixture.stateDir, "antigravity-signin", "state.json"),
        "utf8",
      );
      expect(stateRaw).not.toContain(syntheticAccess);
      expect(stateRaw).not.toContain(syntheticRefresh);
      expect(stateRaw).not.toContain("synthetic-auth-code-123");

      await runtime.dispose();
      await runtime2.dispose();
    } finally {
      await fixture.close();
    }
  });

  it("handles offline Dev retry, Host-leased proactive refresh, idle ACP recycling, exclusion, and durable sign-out", async () => {
    let nowValue = 1_700_000_000_000;
    let hostActivity: "busy" | "loaded" | "none" = "busy";
    const fixture = await createFixture({
      devOffline: true,
      hostActivity: () => hostActivity,
      now: () => nowValue,
    });
    try {
      const tokenV1 = "synthetic-access-v1";
      const tokenV2 = "synthetic-access-v2";
      const refreshSecret = "synthetic-refresh-host-only";
      writeTokenFile(
        fixture.hostAccountDir,
        makeStoredToken({
          accessToken: tokenV1,
          refreshToken: refreshSecret,
          expiresAt: nowValue + 3_600_000,
          email: "owner@example.com",
          authMethod: "gcp",
          projectId: "proj-123",
          region: "us-central1",
          userTier: "standard-tier",
        }),
      );

      let completeLogin!: (ok: boolean) => void;
      const refreshCalls: number[] = [];
      const logoutCalls: string[] = [];
      const cli: AntigravityHostCli = {
        loginSession: async () => ({
          scope: fixture.hostAccountDir,
          start: async (onComplete) => {
            completeLogin = onComplete;
            return {
              verificationUrl: "https://accounts.google.com/o/oauth2/auth?client_id=test2",
              userCode: "",
              inputRequired: true,
            };
          },
          submitCode: async () => {
            completeLogin(true);
          },
          readAccountLabel: async () => "owner@example.com",
          cancel: async () => {},
          dispose: async () => {},
        }),
        refresh: async (accountDir, timeoutMs) => {
          refreshCalls.push(timeoutMs);
          writeTokenFile(
            accountDir,
            makeStoredToken({
              accessToken: tokenV2,
              refreshToken: refreshSecret,
              expiresAt: nowValue + 3_600_000,
              email: "owner@example.com",
              authMethod: "gcp",
              projectId: "proj-123",
              region: "us-central1",
              userTier: "standard-tier",
            }),
          );
        },
        logout: async (accountDir) => {
          logoutCalls.push(accountDir);
          rmSync(antigravityTokenFilePath(accountDir), { force: true });
        },
        identity: async () => ({ email: "owner@example.com", orgId: null }),
        verify: async () => ({ verified: true, email: "owner@example.com" }),
      };

      const runtime = createAntigravitySignInRuntime(fixture.config, fixture.settings, undefined, {
        daemonFeatures: async () => ({
          installationSettingsAuthority: true,
          antigravityInstallationSignIn: true,
        }),
        cli,
        now: () => nowValue,
      });

      // Unlinked default antigravity definition MUST be refused
      expect(() => runtime.read(`environment/${fixture.hostServerId}/antigravity`)).toThrow();

      await runtime.start(fixture.definitionId);
      await vi.waitFor(() =>
        expect(runtime.read(fixture.definitionId).login.status).toBe("waiting"),
      );
      const waiting = runtime.read(fixture.definitionId).login;
      if (waiting.status !== "waiting") throw new Error("expected waiting");
      await runtime.submit(fixture.definitionId, waiting.attemptId, "code-abc");
      await vi.waitFor(() =>
        expect(runtime.read(fixture.definitionId).login.status).toBe("succeeded"),
      );
      await runtime.reconcile();

      // Offline Dev stays pending
      expect(runtime.read(fixture.definitionId).connection.environments).toEqual([
        { serverId: fixture.devServerId, status: "pending" },
      ]);

      // Bring Dev online -> automatic retry projects v1 including GCP metadata
      fixture.setDevOnline(true);
      nowValue += 60_000;
      await runtime.reconcile();
      expect(runtime.read(fixture.definitionId).connection.environments).toEqual([
        { serverId: fixture.devServerId, status: "ready" },
      ]);
      const projectedV1 = JSON.parse(
        readFileSync(antigravityTokenFilePath(fixture.devAccountDir), "utf8"),
      );
      expect(projectedV1.token.access_token).toBe(tokenV1);
      expect(projectedV1.token.refresh_token).toBeUndefined();
      expect(projectedV1.project_id).toBe("proj-123");
      expect(projectedV1.region).toBe("us-central1");
      expect(projectedV1.user_tier).toBe("standard-tier");
      expect(fixture.devRecycled.length).toBe(1);

      // Advance into < 5m refresh window while Host is busy -> lease refused, skipped cleanly
      nowValue = 1_700_000_000_000 + 3_600_000 - (ANTIGRAVITY_REFRESH_LEAD_MS - 10_000);
      await runtime.reconcile();
      expect(refreshCalls.length).toBe(0);

      // Host becomes idle -> lease granted, Host refreshes to v2, Dev receives v2 and recycles idle ACP!
      hostActivity = "none";
      nowValue += 30_000;
      await runtime.reconcile();
      expect(refreshCalls.length).toBe(1);
      const projectedV2 = JSON.parse(
        readFileSync(antigravityTokenFilePath(fixture.devAccountDir), "utf8"),
      );
      expect(projectedV2.token.access_token).toBe(tokenV2);
      expect(fixture.devRecycled.length).toBe(2);

      // Post-connection Dev exclusion -> withdraws Dev token
      await fixture.setDevExcluded(true);
      nowValue += 30_000;
      await runtime.reconcile();
      expect(runtime.read(fixture.definitionId).connection.environments).toEqual([
        { serverId: fixture.devServerId, status: "excluded" },
      ]);
      expect(() => readFileSync(antigravityTokenFilePath(fixture.devAccountDir), "utf8")).toThrow();

      // Re-inclusion re-projects without a second sign-in
      await fixture.setDevExcluded(false);
      nowValue += 30_000;
      await runtime.reconcile();
      expect(runtime.read(fixture.definitionId).connection.environments).toEqual([
        { serverId: fixture.devServerId, status: "ready" },
      ]);

      // Durable sign-out while Dev offline -> disconnecting, then withdraws on reconnect
      fixture.setDevOnline(false);
      const warning = await runtime.signOut(fixture.definitionId);
      expect(warning).toBeNull();
      expect(logoutCalls).toEqual([fixture.hostAccountDir]);
      expect(runtime.read(fixture.definitionId).connection.environments).toEqual([
        { serverId: fixture.devServerId, status: "disconnecting" },
      ]);

      fixture.setDevOnline(true);
      nowValue += 60_000;
      await runtime.reconcile();
      expect(runtime.read(fixture.definitionId).connection.environments).toEqual([
        { serverId: fixture.devServerId, status: "disconnected" },
      ]);
      expect(() => readFileSync(antigravityTokenFilePath(fixture.devAccountDir), "utf8")).toThrow();

      await runtime.dispose();
    } finally {
      await fixture.close();
    }
  });

  it("supports Docker-free Host-only (#1003) installations cleanly", async () => {
    const nowValue = 1_700_000_000_000;
    const fixture = await createFixture({ hostOnly: true, now: () => nowValue });
    try {
      writeTokenFile(
        fixture.hostAccountDir,
        makeStoredToken({
          accessToken: "synthetic-access-host-only",
          refreshToken: "synthetic-refresh-host-only",
          expiresAt: nowValue + 3_600_000,
          email: "solo@example.com",
        }),
      );
      let completeLogin!: (ok: boolean) => void;
      const runtime = createAntigravitySignInRuntime(fixture.config, fixture.settings, undefined, {
        daemonFeatures: async () => ({
          installationSettingsAuthority: true,
          antigravityInstallationSignIn: true,
        }),
        cli: {
          loginSession: async () => ({
            scope: fixture.hostAccountDir,
            start: async (onComplete) => {
              completeLogin = onComplete;
              return {
                verificationUrl: "https://accounts.google.com/o/oauth2/auth?client_id=solo",
                userCode: "",
                inputRequired: true,
              };
            },
            submitCode: async () => {
              completeLogin(true);
            },
            readAccountLabel: async () => "solo@example.com",
            cancel: async () => {},
            dispose: async () => {},
          }),
          refresh: async () => {},
          logout: async () => {},
          identity: async () => ({ email: "solo@example.com", orgId: null }),
          verify: async () => ({ verified: true, email: "solo@example.com" }),
        },
        now: () => nowValue,
      });

      await runtime.start(fixture.definitionId);
      await vi.waitFor(() =>
        expect(runtime.read(fixture.definitionId).login.status).toBe("waiting"),
      );
      const waiting = runtime.read(fixture.definitionId).login;
      if (waiting.status !== "waiting") throw new Error("expected waiting");
      await runtime.submit(fixture.definitionId, waiting.attemptId, "code-solo");
      await vi.waitFor(() =>
        expect(runtime.read(fixture.definitionId).login.status).toBe("succeeded"),
      );
      await runtime.reconcile();
      const status = runtime.read(fixture.definitionId).connection;
      expect(status.signedIn).toBe(true);
      expect(status.needsSignIn).toBe(false);
      expect(status.identity?.email).toBe("solo@example.com");
      expect(status.environments).toEqual([]);
      expect(ANTIGRAVITY_SIGNIN_BINDING_ROUTE).toBe("/api/installation/antigravity/signin/binding");
      expect(ANTIGRAVITY_SIGNIN_LEASE_ROUTE).toBe("/api/installation/antigravity/signin/lease");
      expect(ANTIGRAVITY_SIGNIN_PROJECTION_ROUTE).toBe(
        "/api/installation/antigravity/signin/projection",
      );
      await runtime.dispose();
    } finally {
      await fixture.close();
    }
  });

  it("fails closed in parseAntigravityLoginStatusOutput on unknown/error JSON and error text with emails", () => {
    expect(parseAntigravityLoginStatusOutput("")).toEqual({ loggedIn: false, email: null });
    expect(parseAntigravityLoginStatusOutput("{}")).toEqual({ loggedIn: false, email: null });
    expect(parseAntigravityLoginStatusOutput(JSON.stringify({ logged_in: false }))).toEqual({
      loggedIn: false,
      email: null,
    });
    expect(parseAntigravityLoginStatusOutput(JSON.stringify({ status: "logged_out" }))).toEqual({
      loggedIn: false,
      email: null,
    });
    expect(parseAntigravityLoginStatusOutput(JSON.stringify({ error: "token expired" }))).toEqual({
      loggedIn: false,
      email: null,
    });
    expect(parseAntigravityLoginStatusOutput("Error: token expired for owner@example.com")).toEqual(
      { loggedIn: false, email: null },
    );
    expect(
      parseAntigravityLoginStatusOutput(
        JSON.stringify({ logged_in: true, id_token_email: "owner@example.com" }),
      ),
    ).toEqual({ loggedIn: true, email: "owner@example.com" });
    expect(parseAntigravityLoginStatusOutput("Logged in as owner@example.com")).toEqual({
      loggedIn: true,
      email: "owner@example.com",
    });
  });

  it("verifies via agy login --status on >=1.5.30 and falls back to /usage + id_token_email on pre-1.5.30", async () => {
    const dir = makeTempDir("vorteo-agy-verify-");
    writeTokenFile(
      dir,
      makeStoredToken({
        accessToken: "synthetic-access-verify",
        expiresAt: Date.now() + 3_600_000,
        email: "owner@example.com",
      }),
    );

    // >= 1.5.30 JSON output with matching email
    const res1 = await verifyAntigravityAccount(dir, "owner@example.com", {
      resolveLaunch: async () => ({ executable: "/fake/agy", args: [] }),
      run: async () => ({
        stdout: JSON.stringify({ loggedIn: true, email: "owner@example.com" }),
        stderr: "",
      }),
    });
    expect(res1).toEqual({ verified: true, email: "owner@example.com" });

    // >= 1.5.30 email mismatch rejected
    const res2 = await verifyAntigravityAccount(dir, "owner@example.com", {
      resolveLaunch: async () => ({ executable: "/fake/agy", args: [] }),
      run: async () => ({
        stdout: JSON.stringify({ loggedIn: true, email: "other@example.com" }),
        stderr: "",
      }),
    });
    expect(res2.verified).toBe(false);

    // Pre-1.5.30 fallback: `login --status` throws unknown subcommand -> falls back to `-p /usage` + `id_token_email`
    const calls: string[][] = [];
    const res3 = await verifyAntigravityAccount(dir, "owner@example.com", {
      resolveLaunch: async () => ({ executable: "/fake/agy", args: [] }),
      run: async (_cmd, args) => {
        calls.push(args);
        if (args.includes("login")) {
          const err = Object.assign(new Error("unknown subcommand: login"), {
            stderr: 'Error: unknown subcommand "login"',
          });
          throw err;
        }
        return {
          stdout: JSON.stringify({ status: "SUCCESS", buckets: [] }),
          stderr: "",
        };
      },
    });
    expect(res3).toEqual({ verified: true, email: "owner@example.com" });
    expect(calls[0]).toEqual(["login", "--status"]);
    expect(calls[1]).toEqual([
      "--log-file",
      "/dev/null",
      "-p",
      "/usage",
      "--output-format",
      "json",
    ]);
  });

  it("mounts sanitized owner HTTP routes with Cache-Control: no-store and 400/409 responses", async () => {
    const app = express();
    app.use(express.json());
    const runtime = {
      read: vi.fn((definitionId: string) => {
        if (definitionId === "unknown") throw new Error("synthetic-secret-must-not-leak");
        return {
          login: { status: "idle" as const },
          connection: {
            signedIn: false,
            needsSignIn: false,
            identity: null,
            expiresAt: null,
            refresh: null,
            environments: [],
          },
        };
      }),
      start: vi.fn(),
      submit: vi.fn(),
      cancel: vi.fn(),
      signOut: vi.fn(),
      reconcile: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ReturnType<typeof createAntigravitySignInRuntime>;
    mountAntigravitySignInRoutes(app, runtime);
    const server = await startConsumerServer(app);
    try {
      const ok = await fetch(
        `http://${server.endpoint}/api/installation/owner/antigravity/signin/read`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ definitionId: "managed/1" }),
        },
      );
      expect(ok.status).toBe(200);
      expect(ok.headers.get("cache-control")).toBe("no-store");

      const refused = await fetch(
        `http://${server.endpoint}/api/installation/owner/antigravity/signin/read`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ definitionId: "unknown" }),
        },
      );
      expect(refused.status).toBe(409);
      const refusedText = await refused.text();
      expect(refusedText).not.toContain("synthetic-secret-must-not-leak");

      const bad = await fetch(
        `http://${server.endpoint}/api/installation/owner/antigravity/signin/submit`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ definitionId: "managed/1", attemptId: "not-a-uuid", code: "abc" }),
        },
      );
      expect(bad.status).toBe(400);
    } finally {
      await server.close();
    }
  });
});
