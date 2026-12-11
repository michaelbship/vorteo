import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { withProfileModels, type ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { Session } from "./session.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { AgentManager } from "./agent/agent-manager.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { readProfileRouteFacts } from "./agent/account-order/profile-facts.js";
import type { AccountOrderTurnOptions } from "./agent/account-order/owner-send.js";
import type { AccountOrderReading } from "./agent/account-order/shared-order.js";
import { createTestAgentClient } from "./test-utils/fake-agent-client.js";
import { createNoopWorkspaceGitService } from "./test-utils/workspace-git-service-stub.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "./workspace-registry.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import {
  asCheckoutDiffManager,
  asDaemonConfigStore,
  asDownloadTokenStore,
  asPushNotifications,
  asScheduleService,
  asSessionLogger,
  createAgentMessageDeliveryStub,
  createMessageReceiptsStub,
  createProviderSnapshotManagerStub,
  createTestCreationService,
} from "./test-utils/session-stubs.js";

const OPUS = "claude-opus-4-6";
const SONNET = "claude-sonnet-4-6";
const now = Date.parse("2026-12-10T22:00:00.000Z");
const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString();

function claudeReading(providerId: string, opusUsed: number) {
  return {
    providerId,
    displayName: providerId,
    status: "available" as const,
    planLabel: "Max 20x",
    fetchedAt: iso(-1),
    details: [{ id: "extra_usage", label: "Extra usage", value: "Disabled" }],
    windows: [
      {
        id: "weekly-opus",
        label: "Opus",
        claudeModelFamily: "opus" as const,
        usedPct: opusUsed,
        remainingPct: 100 - opusUsed,
        resetsAt: iso(300),
      },
      {
        id: "weekly-sonnet",
        label: "Sonnet",
        claudeModelFamily: "sonnet" as const,
        usedPct: 10,
        remainingPct: 90,
        resetsAt: iso(600),
      },
    ],
    balances: [],
    error: null,
  };
}

function entry(provider: string) {
  return {
    provider,
    status: "ready",
    enabled: true,
    label: provider,
    models: [OPUS, SONNET].map((id) => ({ provider, id, label: id })),
  };
}

const providers = {
  "claude-work": { extends: "claude", label: "Work" },
  "claude-home": { extends: "claude", label: "Home" },
};

/** The owner's order is Work then Home; Work is out of Opus, Home has room. */
const turns = {
  store: {
    read: async (): Promise<AccountOrderReading> => ({
      kind: "stored",
      revision: 1,
      order: {
        version: 1,
        enabled: true,
        afterLast: "wait",
        rows: [{ account: "claude-work" }, { account: "claude-home" }],
      },
    }),
  },
  getSettings: () => ({ providers }),
  readUsage: () => ({
    fetchedAt: iso(-1),
    providers: [claudeReading("claude-work", 100), claudeReading("claude-home", 10)],
  }),
  readProviders: async () => [entry("claude-work"), entry("claude-home")],
  switchDependencies: {
    agentManager: { isAccountQuotaAllowed: async () => ({ allowed: true }) },
  },
  now: () => now,
} as unknown as AccountOrderTurnOptions;

const planner = withProfileModels(
  { id: "shared-profile/claude/planner", name: "Planner", provider: "claude" },
  [{ provider: "claude", model: OPUS, thinkingOptionId: "high" }],
);
const library: ProfileLibrary = {
  version: 2,
  profiles: [planner],
  defaultProfileId: null,
  aliases: {},
};

interface SessionSetup {
  turns: AccountOrderTurnOptions;
  /** Absent while the coordinator cannot read the list (it then serves none to daemons). */
  library: ProfileLibrary | undefined;
  workflow: Record<string, unknown>;
  profileId: string;
}

const plannerSetup: SessionSetup = {
  turns,
  library,
  workflow: { id: "planner", name: "Planner", model: OPUS },
  profileId: "shared-profile/claude/planner",
};

async function launchFromSession(
  clientType: "mobile" | "cli",
  setup = plannerSetup,
  options: { asWorkerOfOwnerLaunch?: boolean; reportFailures?: boolean } = {},
) {
  const workdir = mkdtempSync(path.join(tmpdir(), "session-profile-route-"));
  const cwd = path.join(workdir, "project");
  mkdirSync(cwd, { recursive: true });
  const logger = {
    child: () => logger,
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const agentStorage = new AgentStorage(path.join(workdir, "agents"), asSessionLogger(logger));
  const agentManager = new AgentManager({
    clients: {
      "claude-work": createTestAgentClient("claude-work"),
      "claude-home": createTestAgentClient("claude-home"),
      "codex-work": createTestAgentClient("codex-work"),
    },
    registry: agentStorage,
    logger: asSessionLogger(logger),
  });
  const settings = {
    ...MutableDaemonConfigSchema.parse({
      mcp: { injectIntoAgents: false },
      providers: setup.turns.getSettings().providers,
      sharedProviderPreferences: {
        version: 1,
        revision: 1,
        legacyProfiles: {},
        providers: {
          claude: {
            defaults: {},
            preferredModels: [],
            preferredThinkingOptions: [],
            defaultWorkflowId: null,
            workflows: [{ provider: "claude", ...setup.workflow }],
          },
        },
      },
    }),
    ...(setup.library ? { profileLibrary: setup.library } : {}),
  };
  const snapshots = createProviderSnapshotManagerStub();
  // The provider's own resolution keeps the requested mode, as a real catalog with that mode does.
  snapshots.resolveCreateConfig.mockImplementation(async ({ requestedMode, featureValues }) => ({
    modeId: requestedMode,
    featureValues,
  }));
  const emitted: unknown[] = [];
  try {
    const session = new Session({
      workspaceRuntimeStore: createWorkspaceRuntimeStore(),
      messageReceipts: createMessageReceiptsStub(),
      agentMessages: createAgentMessageDeliveryStub(),
      creationService: createTestCreationService(),
      clientId: "test-client",
      serverId: "test-server",
      principalId: "owner",
      clientType,
      permissions: OWNER_PERMISSIONS,
      appVersion: null,
      onMessage: (message) => emitted.push(message),
      logger: asSessionLogger(logger),
      downloadTokenStore: asDownloadTokenStore(),
      pushNotifications: asPushNotifications(),
      paseoHome: path.join(workdir, "paseo-home"),
      agentManager,
      agentStorage,
      projectRegistry: new FileBackedProjectRegistry(
        path.join(workdir, "projects.json"),
        asSessionLogger(logger),
      ),
      workspaceRegistry: new FileBackedWorkspaceRegistry(
        path.join(workdir, "workspaces.json"),
        asSessionLogger(logger),
      ),
      scheduleService: asScheduleService(),
      checkoutDiffManager: asCheckoutDiffManager({
        subscribe: async () => ({
          initial: { cwd, files: [], error: null },
          unsubscribe: () => {},
        }),
        scheduleRefreshForCwd: () => {},
        onWorkspaceStateMayHaveChanged: () => {},
        invalidateForge: () => {},
        getMetrics: () => ({
          checkoutDiffTargetCount: 0,
          checkoutDiffSubscriptionCount: 0,
          checkoutDiffWatcherCount: 0,
          checkoutDiffFallbackRefreshTargetCount: 0,
        }),
        dispose: () => {},
      }),
      workspaceGitService: createNoopWorkspaceGitService(),
      daemonConfigStore: asDaemonConfigStore({
        get: () => settings as never,
        onChange: () => () => {},
      }),
      mcpBaseUrl: null,
      stt: null,
      tts: null,
      providerSnapshotManager: snapshots.manager,
      terminalManager: null,
      // As bootstrap.ts wires it.
      readProfileRouteFacts: async ({ choices, cwd: factsCwd, explicitAccount }) =>
        readProfileRouteFacts({
          options: setup.turns,
          choices,
          cwd: factsCwd,
          explicitAccount,
        }),
    } as ConstructorParameters<typeof Session>[0]);

    await session.handleMessage({
      type: "create_agent_request",
      requestId: "req-owner-planner",
      config: { provider: "claude-work", cwd, profileId: setup.profileId },
      attachments: [],
    });
    if (options.asWorkerOfOwnerLaunch) {
      // The owner's thread then creates a worker through the same session, as a subagent does.
      const [parent] = agentManager.listAgents();
      await session.handleMessage({
        type: "create_agent_request",
        requestId: "req-worker",
        config: { provider: "claude-work", cwd, profileId: setup.profileId },
        attachments: [],
        callerAgentId: parent!.id,
      });
      const worker = agentManager.listAgents().find((agent) => agent.id !== parent!.id);
      expect(worker).toBeDefined();
      return {
        provider: worker?.provider,
        model: worker?.config.model,
        modeId: worker?.config.modeId,
        thinkingOptionId: worker?.config.thinkingOptionId,
        profileLaunch: worker?.config.profileLaunch,
      };
    }

    const created = agentManager.listAgents();
    const failures = emitted.filter((message) =>
      JSON.stringify(message).includes("agent_create_failed"),
    );
    if (options.reportFailures) return { created: created.length, failures };
    expect(failures).toEqual([]);
    expect(created).toHaveLength(1);
    return {
      provider: created[0]?.provider,
      model: created[0]?.config.model,
      modeId: created[0]?.config.modeId,
      thinkingOptionId: created[0]?.config.thinkingOptionId,
      profileLaunch: created[0]?.config.profileLaunch,
    };
  } finally {
    agentManager.prepareForShutdown();
    await Promise.all(agentManager.listAgents().map((agent) => agentManager.closeAgent(agent.id)));
    await agentManager.flushForShutdown();
    await agentStorage.flush();
    rmSync(workdir, { recursive: true, force: true });
  }
}

test("the owner's composer launch of a shared profile follows the account order", async () => {
  // The app names Work (filled in, not picked); Work is out of Opus, so Home runs it.
  expect(await launchFromSession("mobile")).toMatchObject({ provider: "claude-home", model: OPUS });
});

test("a create request from a command-line client keeps the account it names", async () => {
  expect(await launchFromSession("cli")).toMatchObject({ provider: "claude-work", model: OPUS });
});

test("an agent creating a worker through the owner's session keeps the account it names", async () => {
  // The path a subagent or Factory-like tool uses: a create request carrying its caller agent.
  expect(
    await launchFromSession("mobile", plannerSetup, { asWorkerOfOwnerLaunch: true }),
  ).toMatchObject({ provider: "claude-work", model: OPUS });
});

test("a profile crossing provider type runs its Codex entry when the Claude entry is out", async () => {
  const reviewer = withProfileModels(
    { id: "shared-profile/claude/reviewer", name: "Reviewer", provider: "claude" },
    [
      { provider: "claude", model: OPUS, thinkingOptionId: "high", modeId: "plan" },
      { provider: "codex", model: "astra", thinkingOptionId: "xhigh", modeId: "full-access" },
    ],
  );
  const crossing: AccountOrderTurnOptions = {
    ...turns,
    store: {
      read: async (): Promise<AccountOrderReading> => ({
        kind: "stored",
        revision: 1,
        order: {
          version: 1,
          enabled: true,
          afterLast: "wait",
          rows: [{ account: "claude-work" }, { account: "codex-work" }],
        },
      }),
    },
    getSettings: () => ({
      providers: { ...providers, "codex-work": { extends: "codex", label: "Codex" } },
    }),
    readUsage: () => ({
      fetchedAt: iso(-1),
      providers: [
        claudeReading("claude-work", 100),
        {
          providerId: "codex-work",
          displayName: "Codex",
          status: "available",
          planLabel: "pro",
          fetchedAt: iso(-1),
          details: [],
          windows: [
            { id: "primary", label: "5h", usedPct: 10, remainingPct: 90, resetsAt: iso(120) },
          ],
          balances: [],
          error: null,
        },
      ],
    }),
    readProviders: async () => [
      { ...entry("claude-work"), models: [{ provider: "claude-work", id: OPUS, label: OPUS }] },
      {
        provider: "codex-work",
        status: "ready",
        enabled: true,
        label: "Codex",
        models: [{ provider: "codex-work", id: "astra", label: "Astra" }],
      },
    ],
  } as unknown as AccountOrderTurnOptions;
  const created = await launchFromSession("mobile", {
    turns: crossing,
    library: { ...library, profiles: [reviewer] },
    workflow: { id: "reviewer", name: "Reviewer", model: OPUS, thinkingOptionId: "high" },
    profileId: reviewer.id,
  });
  expect(created).toMatchObject({
    provider: "codex-work",
    model: "astra",
    modeId: "full-access",
    thinkingOptionId: "xhigh",
    profileLaunch: { providerType: "codex", profile: { provider: "codex-work", model: "astra" } },
  });
});

test("with no profile list served, the owner's launch of a per-provider profile is not routed", async () => {
  // The coordinator could not read library.json, so admission carries no list: the launch runs
  // the per-provider profile on the account the app named, as before profiles.
  expect(await launchFromSession("mobile", { ...plannerSetup, library: undefined })).toMatchObject({
    provider: "claude-work",
    model: OPUS,
  });
});

test("with no profile list served, an id only the list knows is refused clearly", async () => {
  // An earlier id the list recorded for Planner. With the list it launches (and is routed)...
  const earlier = "shared-profile/claude/old-planner";
  const withList = { ...library, aliases: { [earlier]: planner.id } };
  expect(
    await launchFromSession("mobile", { ...plannerSetup, library: withList, profileId: earlier }),
  ).toMatchObject({ provider: "claude-home", model: OPUS });
  // ...and without it the daemon refuses it with the plain reason, never an exception.
  const outcome = (await launchFromSession(
    "mobile",
    { ...plannerSetup, library: undefined, profileId: earlier },
    { reportFailures: true },
  )) as { created: number; failures: unknown[] };
  expect(outcome.created).toBe(0);
  expect(outcome.failures).toHaveLength(1);
  expect(JSON.stringify(outcome.failures)).toContain("Selected profile not found.");
});
