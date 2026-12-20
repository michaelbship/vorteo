import { mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import type { Server as HTTPServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderAccountSupport } from "@getpaseo/plugin/server/provider";
import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ProviderUsageService } from "../services/quota-fetcher/service.js";
import {
  CLAUDE_START_FAILURE,
  CODEX_START_FAILURE,
  type ProviderLoginService,
} from "../services/provider-login/service.js";
import type { AgentManager } from "./agent/agent-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { ProviderDefinition } from "./agent/provider-registry.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { DaemonConfigStore, MutableDaemonConfig } from "./daemon-config-store.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { SessionOutboundMessage } from "./messages.js";
import type { PushNotificationSender } from "./push/index.js";
import type { ScheduleService } from "./schedule/service.js";
import { Session, type SessionOptions } from "./session.js";
import { asInternals, createStub } from "./test-utils/class-mocks.js";
import {
  asAgentManager,
  asAgentStorage,
  asCheckoutDiffManager,
  asDaemonConfigStore,
  asDownloadTokenStore,
  asGitHubService,
  asPushNotifications,
  asScheduleService,
  asWorkspaceGitService,
  createAgentMessageDeliveryStub,
  createMessageReceiptsStub,
  createProviderSnapshotManagerStub,
  createTestCreationService,
  findByType,
} from "./test-utils/session-stubs.js";
import type { WorkspaceAutoName } from "./workspace-auto-name.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";

const wsModuleMock = vi.hoisted(() => {
  class MockWebSocketServer {
    readonly handlers = new Map<string, (...args: unknown[]) => void>();

    on(event: string, handler: (...args: unknown[]) => void) {
      this.handlers.set(event, handler);
      return this;
    }

    close() {
      // no-op
    }
  }

  return { MockWebSocketServer };
});

vi.mock("ws", () => ({
  WebSocketServer: wsModuleMock.MockWebSocketServer,
}));

import { VoiceAssistantWebSocketServer } from "./websocket-server.js";

const tempDirs: string[] = [];
const activeServers: VoiceAssistantWebSocketServer[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.clearAllMocks();
  while (activeServers.length > 0) {
    const server = activeServers.pop();
    await server?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createInMemoryConfigStore(initialProviders: MutableDaemonConfig["providers"] = {}) {
  let config: MutableDaemonConfig = {
    mcp: { injectIntoAgents: false },
    providers: { ...initialProviders },
  } as MutableDaemonConfig;

  const createProviderAccountBinding = vi.fn<DaemonConfigStore["createProviderAccountBinding"]>(
    async (providerId, provider, assertExistingBinding) => {
      const existing = config.providers[providerId];
      if (assertExistingBinding && existing) {
        assertExistingBinding(existing);
        return config;
      }
      config = {
        ...config,
        providers: { ...config.providers, [providerId]: provider },
      };
      return config;
    },
  );

  const patchFromClient = vi.fn<DaemonConfigStore["patchFromClient"]>(async (patch) => {
    const nextProviders = { ...config.providers };
    for (const id of patch.removeProviders ?? []) {
      delete nextProviders[id];
    }
    for (const [id, entry] of Object.entries(patch.providers ?? {})) {
      nextProviders[id] = { ...nextProviders[id], ...entry };
    }
    config = { ...config, providers: nextProviders };
    return config;
  });

  const store = asDaemonConfigStore({
    readServicePorts: async () => undefined,
    readInstallationSettingsAuthority: async () => null,
    get: () => config,
    createProviderAccountBinding,
    patchFromClient,
    onChange: vi.fn(() => () => {}),
    onApply: vi.fn(() => () => {}),
  });

  return {
    store,
    getConfig: () => config,
    createProviderAccountBinding,
    patchFromClient,
  };
}

function createSessionWithProviders(options: {
  paseoHome: string;
  messages: SessionOutboundMessage[];
  store: DaemonConfigStore;
  definitions: Record<string, Partial<ProviderDefinition>>;
  isPluginProvider?: (providerId: string) => boolean;
}) {
  const snapshotStub = createProviderSnapshotManagerStub();
  const manager = Object.assign(snapshotStub.manager, {
    isProviderRefreshing: vi.fn(() => false),
    isPluginProvider: vi.fn((id: string) => options.isPluginProvider?.(id) ?? false),
    getProviderDefinition: vi.fn(
      (id: string) => options.definitions[id] as ProviderDefinition | undefined,
    ),
  }) as ProviderSnapshotManager;

  snapshotStub.hasProvider.mockImplementation((id) => Boolean(options.definitions[id]));
  snapshotStub.getProviderLabel.mockImplementation((id) => options.definitions[id]?.label ?? id);

  const sessionOptions: SessionOptions = {
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    messageReceipts: createMessageReceiptsStub(),
    agentMessages: createAgentMessageDeliveryStub(),
    creationService: createTestCreationService(),
    clientId: "test-client",
    onMessage: (message) => options.messages.push(message),
    onMessageToSource: (_source, message) => options.messages.push(message),
    logger: pino({ level: "silent" }),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    paseoHome: options.paseoHome,
    agentManager: asAgentManager({
      listAgents: vi.fn(() => []),
      listProviderSubagentActivity: vi.fn(() => []),
      subscribe: vi.fn(() => () => {}),
      isProviderInUse: vi.fn(() => false),
    }),
    agentStorage: asAgentStorage({
      get: vi.fn().mockResolvedValue(undefined),
      list: vi.fn().mockResolvedValue([]),
    }),
    projectRegistry: createStub<SessionOptions["projectRegistry"]>({
      list: vi.fn().mockResolvedValue([]),
    }),
    workspaceRegistry: createStub<SessionOptions["workspaceRegistry"]>({
      get: vi.fn(),
      list: vi.fn().mockResolvedValue([]),
    }),
    scheduleService: asScheduleService(),
    checkoutDiffManager: asCheckoutDiffManager({ scheduleRefreshForCwd: vi.fn() }),
    github: asGitHubService({}),
    workspaceGitService: asWorkspaceGitService({}),
    workspaceAutoName: createStub<WorkspaceAutoName>({
      scheduleForWorktree: () => {},
      scheduleForDirectory: () => {},
    }),
    daemonConfigStore: options.store,
    stt: null,
    tts: null,
    terminalManager: null,
    providerSnapshotManager: manager,
    providerUsageService: createStub<ProviderUsageService>({
      invalidate: vi.fn(),
      listUsage: vi.fn(async () => ({ fetchedAt: new Date().toISOString(), providers: [] })),
    }),
    permissions: OWNER_PERMISSIONS,
  };

  return new Session(sessionOptions);
}

describe("generic provider account session & websocket wiring", () => {
  test("provider.account.create.request creates a generic binding and returns provider.account.create.response", async () => {
    const paseoHome = createTempDir("paseo-generic-create-");
    const messages: SessionOutboundMessage[] = [];
    const { store, getConfig, createProviderAccountBinding } = createInMemoryConfigStore();
    const creationId = "11111111-1111-4111-8111-111111111111";

    const accountSupport: ProviderAccountSupport = {
      loginMode: "oauth-code",
      validateOptions(options) {
        if (options?.region !== "us") {
          return { ok: false, error: "Unsupported region" };
        }
        return { ok: true, value: { region: "us" } };
      },
      buildEnv({ accountDir, options }) {
        return {
          HOME: accountDir,
          PLUGIN_REGION: String(options?.region ?? ""),
        };
      },
    };

    const session = createSessionWithProviders({
      paseoHome,
      messages,
      store,
      definitions: {
        antigravity: {
          id: "antigravity",
          label: "Antigravity",
          derivedFromProviderId: null,
          accountSupport,
        },
      },
    });

    await session.handleMessage({
      type: "provider.account.create.request",
      requestId: "req-create-1",
      baseProviderId: "antigravity",
      creationId,
      name: "Work Antigravity",
      options: { region: "us" },
    });

    const expectedProviderId = `antigravity-account-${creationId}`;
    expect(createProviderAccountBinding).toHaveBeenCalledTimes(1);
    expect(getConfig().providers[expectedProviderId]).toEqual({
      extends: "antigravity",
      label: "Work Antigravity",
      enabled: true,
      env: {
        HOME: join(paseoHome, "antigravity-accounts", expectedProviderId),
        PLUGIN_REGION: "us",
      },
    });
    expect(findByType(messages, "provider.account.create.response")).toEqual({
      type: "provider.account.create.response",
      payload: {
        requestId: "req-create-1",
        providerId: expectedProviderId,
        name: "Work Antigravity",
      },
    });
  });

  test("provider.account.create.request rejects providers without accountSupport with a handler_error", async () => {
    const paseoHome = createTempDir("paseo-generic-reject-");
    const messages: SessionOutboundMessage[] = [];
    const { store, createProviderAccountBinding } = createInMemoryConfigStore();
    const creationId = "22222222-2222-4222-8222-222222222222";

    const session = createSessionWithProviders({
      paseoHome,
      messages,
      store,
      definitions: {
        opencode: {
          id: "opencode",
          label: "OpenCode",
        },
      },
    });

    await session.handleMessage({
      type: "provider.account.create.request",
      requestId: "req-reject-1",
      baseProviderId: "opencode",
      creationId,
      name: "Unsupported",
    });

    expect(createProviderAccountBinding).not.toHaveBeenCalled();
    expect(findByType(messages, "provider.account.create.response")).toBeUndefined();
    expect(findByType(messages, "rpc_error")).toEqual({
      type: "rpc_error",
      payload: {
        requestId: "req-reject-1",
        requestType: "provider.account.create.request",
        error: "Request failed: Provider 'opencode' does not support additional accounts.",
        code: "handler_error",
      },
    });
  });

  test("provider.connection.remove.request invokes signOutGenericAccount for managed generic accounts and surfaces warnings", async () => {
    const paseoHome = createTempDir("paseo-generic-remove-");
    const messages: SessionOutboundMessage[] = [];
    const creationId = "33333333-3333-4333-8333-333333333333";
    const providerId = `antigravity-account-${creationId}`;
    const accountDir = join(paseoHome, "antigravity-accounts", providerId);
    mkdirSync(accountDir, { recursive: true });

    const signOut = vi.fn<NonNullable<ProviderAccountSupport["signOut"]>>(async () => ({
      warning: "Remote session could not be revoked.",
    }));

    const { store, getConfig } = createInMemoryConfigStore({
      [providerId]: {
        extends: "antigravity",
        label: "Work Antigravity",
        enabled: true,
        command: [process.execPath, "-e", "process.exit(0)"],
        env: { HOME: accountDir },
      },
    });

    const session = createSessionWithProviders({
      paseoHome,
      messages,
      store,
      definitions: {
        antigravity: {
          id: "antigravity",
          label: "Antigravity",
          accountSupport: {
            loginMode: "oauth-code",
            buildEnv: ({ accountDir: dir }) => ({ HOME: dir }),
            signOut,
          },
        },
        [providerId]: {
          id: providerId,
          label: "Work Antigravity",
          derivedFromProviderId: "antigravity",
          configuration: {
            definition: {
              id: providerId,
              label: "Work Antigravity",
              description: "Derived",
              defaultModeId: null,
              modes: [],
            },
            runtimeSettings: {
              command: { mode: "replace", argv: [process.execPath, "-e", "process.exit(0)"] },
              env: { HOME: accountDir },
            },
            profileModels: [],
            additionalModels: [],
            profileModelsAreAdditive: false,
            enabled: true,
            derivedFromProviderId: "antigravity",
          },
        },
      },
    });

    await session.handleMessage({
      type: "provider.connection.preview_remove.request",
      requestId: "req-preview-1",
      providerId,
    });
    const preview = findByType(messages, "provider.connection.preview_remove.response");
    expect(preview?.payload.plan.credentials).toBe("managed");

    await session.handleMessage({
      type: "provider.connection.remove.request",
      requestId: "req-remove-1",
      providerId,
      revision: preview!.payload.plan.revision,
    });

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledWith({
      accountDir,
      launch: expect.objectContaining({
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
      }),
    });
    expect(existsSync(accountDir)).toBe(false);
    expect(getConfig().providers[providerId]).toBeUndefined();
    expect(findByType(messages, "provider.connection.remove.response")).toEqual({
      type: "provider.connection.remove.response",
      payload: {
        requestId: "req-remove-1",
        plan: preview!.payload.plan,
        warning: "Remote session could not be revoked.",
      },
    });
  });

  test("VoiceAssistantWebSocketServer advertises genericAccountCreation and resolves startFailureMessage from provider accounts", async () => {
    const paseoHome = createTempDir("paseo-ws-generic-");
    const logger = {
      child: vi.fn((): unknown => logger),
      trace: vi.fn(),
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    const definitions: Record<string, Partial<ProviderDefinition>> = {
      claude: { id: "claude", label: "Claude", derivedFromProviderId: null },
      codex: { id: "codex", label: "Codex", derivedFromProviderId: null },
      antigravity: {
        id: "antigravity",
        label: "Antigravity",
        derivedFromProviderId: null,
        accounts: {
          loginMode: "oauth-code",
          startFailureMessage: "Antigravity CLI sign-in could not start.",
        },
      },
      "antigravity-account-1": {
        id: "antigravity-account-1",
        label: "Antigravity Work",
        derivedFromProviderId: "antigravity",
      },
    };

    const snapshotStub = createProviderSnapshotManagerStub();
    const providerSnapshotManager = Object.assign(snapshotStub.manager, {
      getProviderDefinition: vi.fn(
        (id: string) => definitions[id] as ProviderDefinition | undefined,
      ),
    }) as ProviderSnapshotManager;

    snapshotStub.getAgentManagerProviderState.mockReturnValue({
      providerDefinitions: {
        claude: { enabled: true, derivedFromProviderId: null, applyToolPolicy: vi.fn() },
        codex: { enabled: true, derivedFromProviderId: null, applyToolPolicy: vi.fn() },
        "antigravity-account-1": {
          enabled: true,
          derivedFromProviderId: "antigravity",
          applyToolPolicy: vi.fn(),
        },
      },
      clients: {
        claude: {
          openAccountLoginSession: async () => {
            throw new Error("claude fail");
          },
        } as never,
        codex: {
          openAccountLoginSession: async () => {
            throw new Error("codex fail");
          },
        } as never,
        "antigravity-account-1": {
          openAccountLoginSession: async () => {
            throw new Error("agy fail");
          },
        } as never,
      },
    });

    const server = new VoiceAssistantWebSocketServer(
      createStub<HTTPServer>({}),
      createStub<pino.Logger>(logger),
      "srv-generic",
      createStub<AgentManager>({
        supportsRestartContinuation: vi.fn(() => false),
        supportsChecklistWakeConditions: vi.fn(() => false),
        subscribe: vi.fn(() => () => {}),
        setAgentAttentionCallback: vi.fn(),
        setQuestionAskedCallback: vi.fn(),
        setOwnerCommandRecords: vi.fn(),
        countActiveProviderSubagents: vi.fn(() => 0),
        getMetricsSnapshot: vi.fn(() => ({
          total: 0,
          byLifecycle: {},
          withActiveForegroundTurn: 0,
          timelineStats: { totalItems: 0, maxItemsPerAgent: 0 },
        })),
      }),
      createStub<AgentStorage>({}),
      createStub<DownloadTokenStore>({}),
      paseoHome,
      createStub<DaemonConfigStore>({
        hasOriginAdmissionOwner: vi.fn(() => false),
        get: vi.fn(() => ({ providers: {} })),
        onApply: vi.fn(() => () => {}),
        onChange: vi.fn(() => () => {}),
      }),
      null,
      { allowedOrigins: new Set() },
      createStub<WorkspaceAutoName>({
        scheduleForWorktree: () => {},
        scheduleForDirectory: () => {},
      }),
      createWorkspaceRuntimeStore(),
      undefined,
      undefined,
      undefined,
      undefined,
      "1.2.3-test",
      undefined,
      undefined,
      undefined,
      createStub<ScheduleService>({ onChange: vi.fn(() => () => {}) }),
      createStub<CheckoutDiffManager>({
        subscribe: vi.fn(),
        scheduleRefreshForCwd: vi.fn(),
        getMetrics: vi.fn(() => ({
          checkoutDiffTargetCount: 0,
          checkoutDiffSubscriptionCount: 0,
          checkoutDiffWatcherCount: 0,
          checkoutDiffFallbackRefreshTargetCount: 0,
        })),
        dispose: vi.fn(),
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createStub<PushNotificationSender>({ send: vi.fn(async () => {}) }),
      providerSnapshotManager,
    );
    activeServers.push(server);

    const internals = asInternals<{
      providerLoginService: ProviderLoginService;
      buildServerInfoStatusPayload(session: unknown): {
        features: {
          genericAccountCreation?: boolean;
          claudeFullSignIn?: boolean;
        };
      };
    }>(server);

    const serverInfo = internals.buildServerInfoStatusPayload({
      clientCapabilities: null,
      clientType: "browser",
      principalId: "owner",
      getHostSourceId: () => "srv_test",
      getPermissions: () => [],
      // Per-socket gates the payload asks the session about; closed here.
      canMutateExecutionNodes: () => false,
      canManageWebPush: () => false,
      canRunHostDeviceLogin: () => false,
    });
    expect(serverInfo.features.genericAccountCreation).toBe(true);
    expect(serverInfo.features.claudeFullSignIn).toBe(true);

    internals.providerLoginService.start("antigravity-account-1");
    await expect
      .poll(() => internals.providerLoginService.read("antigravity-account-1"))
      .toMatchObject({
        status: "failed",
        message: "Antigravity CLI sign-in could not start.",
      });

    internals.providerLoginService.start("claude");
    await expect
      .poll(() => internals.providerLoginService.read("claude"))
      .toMatchObject({
        status: "failed",
        message: CLAUDE_START_FAILURE,
      });

    internals.providerLoginService.start("codex");
    await expect
      .poll(() => internals.providerLoginService.read("codex"))
      .toMatchObject({
        status: "failed",
        message: CODEX_START_FAILURE,
      });
  });
});
