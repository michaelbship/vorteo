import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, test, vi } from "vitest";
import { withProfileModels, type ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { Session } from "./session.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { AgentManager } from "./agent/agent-manager.js";
import { AgentStorage } from "./agent/agent-storage.js";
import {
  PROFILE_ROUTE_DEADLINE_MS,
  readProfileRouteFacts,
} from "./agent/account-order/profile-facts.js";
import type { AccountOrderTurnOptions } from "./agent/account-order/owner-send.js";
import type { AccountOrderReading } from "./agent/account-order/shared-order.js";
import { createTestAgentClient } from "./test-utils/fake-agent-client.js";
import { AccountQuotaGate } from "./agent/usage-limit/account-quota-gate.js";
import { mayGoPastPlan } from "./agent/account-order/paid-usage.js";
import type { DaemonPaidUsage } from "@getpaseo/protocol/installation-settings";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { writeFileSync } from "node:fs";
import { readInstallationSettings } from "./execution-installation/settings/projection.js";
import { profilePolicyIdentity } from "@getpaseo/protocol/provider-preferences";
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
/** A model gateway on this Host (pay-per-use), used by the money-rule tests. */
const GATEWAY = "gateway-account-studio";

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
  /** As bootstrap wires it: waits for the named accounts' catalogs (wait: true). */
  readCatalog?: (input: { cwd: string; providers: string[] }) => Promise<readonly unknown[]>;
  /** Daemon settings beside providers and profiles (for example the primary connection). */
  extraSettings?: Record<string, unknown>;
  /** What the launch's project excludes (local account ids, profile identities); via admission. */
  projectPolicy?: { accounts?: string[]; profileIds?: string[] };
  /** Daemon accounts the installation does not bind (e.g. a built-in provider entry); via admission. */
  unbound?: string[];
}

const plannerSetup: SessionSetup = {
  turns,
  library,
  workflow: { id: "planner", name: "Planner", model: OPUS },
  profileId: "shared-profile/claude/planner",
};

interface OwnerRequestFields {
  accountChosenByOwner?: boolean;
  clientMessageId?: string;
  provider?: string;
  /** A launch on an account's own defaults, with no profile. */
  withoutProfile?: boolean;
}

/** The owner's create request for the profile, as the app sends it (Work filled in). */
function ownerCreateRequest(
  requestId: string,
  cwd: string,
  profileId: string,
  request: OwnerRequestFields | undefined,
) {
  return {
    type: "create_agent_request" as const,
    requestId,
    config: {
      provider: request?.provider ?? "claude-work",
      cwd,
      ...(request?.withoutProfile ? {} : { profileId }),
      ...(request?.accountChosenByOwner ? { accountChosenByOwner: true } : {}),
    },
    attachments: [],
    ...(request?.clientMessageId ? { clientMessageId: request.clientMessageId } : {}),
  };
}

/** The account, model and launch settings of a created agent, as the daemon holds them. */
function agentSummary(
  agent:
    | {
        provider: string;
        config: Partial<Record<"model" | "modeId" | "thinkingOptionId" | "profileLaunch", unknown>>;
      }
    | undefined,
) {
  return {
    provider: agent?.provider,
    model: agent?.config.model,
    modeId: agent?.config.modeId,
    thinkingOptionId: agent?.config.thinkingOptionId,
    profileLaunch: agent?.config.profileLaunch,
  };
}

/** What the app reads back: each create's status, error, and the created agent's account and profile. */
function repliesOf(emitted: readonly unknown[]) {
  return emitted.flatMap((message) => {
    const payload = (message as { type?: string; payload?: Record<string, unknown> }).payload;
    if ((message as { type?: string }).type !== "status" || !payload) return [];
    if (payload.status !== "agent_created" && payload.status !== "agent_create_failed") return [];
    const agent = payload.agent as { provider?: string; profile?: { id: string } } | undefined;
    return [
      {
        status: payload.status,
        ...(payload.error ? { error: payload.error } : {}),
        ...(agent ? { provider: agent.provider, profileId: agent.profile?.id } : {}),
      },
    ];
  });
}

/** The daemon's own settings: with the list in them, or (via admission) bound to an installation. */
function daemonSettings(setup: SessionSetup, viaAdmission: boolean) {
  const preferences = {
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
  };
  const binding = {
    installationId: "6a1d6c52-5a4e-4b8e-9d3a-0c1f2e3d4b5a",
    serverId: "test-server",
    environment: "host" as const,
    revision: 1,
  };
  const settings = {
    ...MutableDaemonConfigSchema.parse({
      mcp: { injectIntoAgents: false },
      providers: setup.turns.getSettings().providers,
      sharedProviderPreferences: viaAdmission
        ? { ...preferences, installation: binding }
        : preferences,
    }),
    ...(setup.library && !viaAdmission ? { profileLibrary: setup.library } : {}),
    ...setup.extraSettings,
  };
  return { settings, preferences, binding };
}

async function launchFromSession(
  clientType: "mobile" | "cli",
  setup = plannerSetup,
  options: {
    asWorkerOfOwnerLaunch?: boolean;
    reportFailures?: boolean;
    /** Runs beside the owner's create request (to move fake time while the launch waits). */
    whileLaunching?: () => Promise<void>;
    infoLogged?: unknown[][];
    /** Fields of the owner's create request beyond provider, cwd and profile. */
    request?: OwnerRequestFields;
    /** Accounts whose client is gone from the daemon (removed since the draft opened). */
    unregistered?: string[];
    /** Counts the route facts reads (a launch that steps aside makes none). */
    factsReads?: { count: number };
    /** The same request sent again (the app's retry), each after its own preparation. */
    retries?: Array<() => void>;
    /**
     * Deliver the profile list as a real admitted Host daemon gets it: through installation
     * admission (a loopback coordinator stub read by the real admission readers), not in the
     * daemon's own config.
     */
    viaAdmission?: boolean;
    /**
     * "When a plan runs out" for the daemon's launch quota gate. Its usage reading has the
     * launched account's plan used up with Claude extra usage on; after the launch, the created
     * thread's next queued turn is put through the gate and reported as `queuedTurnRuns`.
     */
    paidUsage?: DaemonPaidUsage;
    /** The worker's create request (asWorkerOfOwnerLaunch) also carries accountChosenByOwner. */
    workerClaimsOwnerPick?: boolean;
    /** After the create, a profile switch of the new thread with these fields (given its id). */
    thenSwitch?: (threadId: string) => Record<string, unknown>;
  } = {},
) {
  const workdir = mkdtempSync(path.join(tmpdir(), "session-profile-route-"));
  const cwd = path.join(workdir, "project");
  mkdirSync(cwd, { recursive: true });
  const logger = {
    child: () => logger,
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn((...args: unknown[]) => options.infoLogged?.push(args)),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const agentStorage = new AgentStorage(path.join(workdir, "agents"), asSessionLogger(logger));
  const agentManager = new AgentManager({
    // A removed account's client is gone from a real daemon too.
    clients: Object.fromEntries(
      ["claude-work", "claude-home", "codex-work", GATEWAY, "antigravity", "claude"]
        .filter((id) => !options.unregistered?.includes(id))
        .map((id) => [id, createTestAgentClient(id)]),
    ),
    registry: agentStorage,
    logger: asSessionLogger(logger),
  });
  const { settings, preferences, binding } = daemonSettings(setup, options.viaAdmission === true);
  if (options.paidUsage) {
    const paidUsage = options.paidUsage;
    // Wired as bootstrap.ts wires it; every account's plan is used up and extra usage is on.
    agentManager.setAccountQuotaGate(
      new AccountQuotaGate({
        // The gate judges resets against the real clock, so this reading is timed by it too.
        readCachedUsage: async () => ({
          fetchedAt: new Date().toISOString(),
          providers: ["claude-work", "claude-home"].map((providerId) => ({
            providerId,
            providerLabel: providerId,
            status: "available" as const,
            fetchedAt: new Date().toISOString(),
            planLabel: "Max 20x",
            details: [{ id: "extra_usage", label: "Extra usage", value: "Enabled" }],
            windows: [
              {
                id: "weekly",
                label: "Weekly",
                usedPct: 100,
                remainingPct: 0,
                resetsAt: new Date(Date.now() + 600 * 60_000).toISOString(),
              },
            ],
          })) as never,
        }),
        readHeldThreads: (provider) => agentManager.readHeldThreadsForProvider(provider),
        // These test accounts are Claude accounts (the real daemon resolves them through their
        // `extends: "claude"`; the test clients register under their own ids).
        resolveProviderType: (provider) =>
          provider.startsWith("claude") ? "claude" : agentManager.resolveProviderType(provider),
        mayGoPastPlan: ({ provider, providerType, usage, ownerPicked }) =>
          mayGoPastPlan({
            paidUsage,
            providerId: provider,
            providerType,
            gateway: false,
            reading: usage,
            ownerPicked,
          }),
      }),
    );
  }
  const admission = options.viaAdmission
    ? await startAdmissionStub({
        binding,
        preferences,
        library: setup.library,
        providers: setup.turns.getSettings().providers as Record<string, { label?: string }>,
        cwd,
        projectPolicy: setup.projectPolicy,
        unbound: setup.unbound,
      })
    : null;
  const snapshots = createProviderSnapshotManagerStub();
  // The provider's own resolution keeps the requested mode, as a real catalog with that mode does.
  snapshots.resolveCreateConfig.mockImplementation(async ({ requestedMode, featureValues }) => ({
    modeId: requestedMode,
    featureValues,
  }));
  const emitted: unknown[] = [];
  const ownerRequest = (requestId: string) =>
    ownerCreateRequest(requestId, cwd, setup.profileId, options.request);
  const replies = () => repliesOf(emitted);
  let factsReadCount = 0;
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
      // A current app: it sees every account, as the message-id create path checks.
      appVersion: "26.12.901",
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
      readProfileRouteFacts: async ({
        choices,
        cwd: factsCwd,
        explicitAccount,
        excludedAccounts,
        routableAccounts,
      }) => {
        if (options.factsReads) options.factsReads.count += 1;
        factsReadCount += 1;
        return readProfileRouteFacts({
          options: setup.turns,
          choices,
          cwd: factsCwd,
          explicitAccount,
          excludedAccounts,
          routableAccounts,
          readCatalog: setup.readCatalog as never,
        });
      },
    } as ConstructorParameters<typeof Session>[0]);

    // As a connecting app does: its connection is registered with its app version, which the
    // message-id create path reads to decide which accounts that client can see.
    const connection = {};
    session.updateClientCapabilities(null, connection, "26.12.901");
    await Promise.all([
      session.handleMessage(ownerRequest("req-owner-planner"), connection),
      options.whileLaunching?.(),
    ]);
    for (const [index, prepare] of (options.retries ?? []).entries()) {
      prepare();
      await session.handleMessage(ownerRequest(`req-owner-retry-${index + 1}`), connection);
    }
    if (options.thenSwitch) {
      const [thread] = agentManager.listAgents();
      const readsBefore = factsReadCount;
      await session.handleMessage(
        {
          type: "agent.profile.switch.request",
          requestId: "req-switch",
          agentId: thread!.id,
          provider: "claude-home",
          profileId: setup.profileId,
          ...options.thenSwitch(thread!.id),
        } as never,
        connection,
      );
      return {
        switchReplies: emitted.flatMap((message) => {
          const { type, payload } = message as { type?: string; payload?: Record<string, unknown> };
          return type === "agent.profile.switch.response"
            ? [{ accepted: payload?.accepted, error: payload?.error }]
            : [];
        }),
        switchFactsReads: factsReadCount - readsBefore,
      };
    }
    if (options.asWorkerOfOwnerLaunch) {
      // The owner's thread then creates a worker through the same session, as a subagent does.
      const [parent] = agentManager.listAgents();
      await session.handleMessage(
        {
          type: "create_agent_request",
          requestId: "req-worker",
          config: {
            provider: "claude-work",
            cwd,
            profileId: setup.profileId,
            ...(options.workerClaimsOwnerPick ? { accountChosenByOwner: true } : {}),
          },
          attachments: [],
          callerAgentId: parent!.id,
        },
        connection,
      );
      const worker = agentManager.listAgents().find((agent) => agent.id !== parent!.id);
      expect(worker).toBeDefined();
      return {
        ...agentSummary(worker),
        ...(options.paidUsage
          ? { queuedTurnRuns: await agentManager.admitQueuedMessageQuota(worker!.id) }
          : {}),
      };
    }

    const created = agentManager.listAgents();
    const failures = emitted.filter((message) =>
      JSON.stringify(message).includes("agent_create_failed"),
    );
    if (options.reportFailures) {
      await agentStorage.flush();
      const stored = JSON.stringify(await agentStorage.list());
      return {
        created: created.length,
        failures,
        replies: replies(),
        // The per-launch flag must reach neither a live agent's config nor its stored record.
        flagKept:
          created.some((agent) => "accountChosenByOwner" in (agent.config ?? {})) ||
          stored.includes("accountChosenByOwner"),
      };
    }
    expect(failures).toEqual([]);
    expect(created).toHaveLength(1);
    return {
      replies: replies(),
      ...agentSummary(created[0]),
      ...(options.paidUsage
        ? { queuedTurnRuns: await agentManager.admitQueuedMessageQuota(created[0]!.id) }
        : {}),
    };
  } finally {
    await admission?.stop();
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

test("a create request from a command-line client follows the profile's order", async () => {
  // It names Work, which is not the owner's pick: Work is out of Opus, so Home runs it.
  expect(await launchFromSession("cli")).toMatchObject({ provider: "claude-home", model: OPUS });
});

test("an agent creating a helper through the owner's session follows the profile's order", async () => {
  // The path a subagent uses: a create request carrying its caller agent, which has no worker.
  expect(
    await launchFromSession("mobile", plannerSetup, { asWorkerOfOwnerLaunch: true }),
  ).toMatchObject({ provider: "claude-home", model: OPUS });
});

describe("B1: only the owner's own app may make a switch use account order", () => {
  // assertProfileSwitchRouteRequest: refused before any account fact is read.
  test.each([
    { name: "a command-line client", client: "cli" as const, fields: { routeProfile: true } },
    {
      name: "a request with callerAgentId",
      client: "mobile" as const,
      fields: (threadId: string) => ({ routeProfile: true, callerAgentId: threadId }),
    },
    {
      name: "no profile",
      client: "mobile" as const,
      fields: { routeProfile: true, profileId: undefined },
    },
    { name: "a dry run", client: "mobile" as const, fields: { routeProfile: true, dryRun: true } },
    {
      name: "an owner's pick without routing",
      client: "mobile" as const,
      fields: { accountChosenByOwner: true },
    },
  ])("$name is refused", async ({ client, fields }) => {
    expect(
      await launchFromSession(client, plannerSetup, {
        thenSwitch: (threadId) => (typeof fields === "function" ? fields(threadId) : fields),
      }),
    ).toEqual({
      switchReplies: [
        { accepted: false, error: "This request cannot use account order to switch profiles." },
      ],
      switchFactsReads: 0,
    });
  });
});

describe("B1: only the owner's own app tap may take an account past its plan", () => {
  // Every account's plan is used up and Claude extra usage is on. The request names Work, with
  // no profile, and claims accountChosenByOwner: only the owner app's own new thread (session.ts
  // isOwnerAppNewThread, routeProfile) may count as the owner's pick.
  const WAIT: DaemonPaidUsage = { mode: "wait", accounts: {} };
  const CLAUDE_PICK: DaemonPaidUsage = { mode: "per-account", accounts: {} };
  const claim = { accountChosenByOwner: true, withoutProfile: true };
  for (const [name, paidUsage] of [
    ["Wait", WAIT],
    ['Claude on "Only if I pick" (the default)', CLAUDE_PICK],
  ] as const) {
    test(`${name}: a command-line client claiming the owner's pick waits`, async () => {
      expect(
        await launchFromSession("cli", plannerSetup, { paidUsage, request: claim }),
      ).toMatchObject({
        provider: "claude-work",
        queuedTurnRuns: false,
      });
    });

    test(`${name}: a create request with callerAgentId claiming the owner's pick waits`, async () => {
      expect(
        await launchFromSession("mobile", plannerSetup, {
          paidUsage,
          request: { withoutProfile: true },
          asWorkerOfOwnerLaunch: true,
          workerClaimsOwnerPick: true,
        }),
        // The claim neither keeps Work (the profile's order places it) nor unlocks paid usage.
      ).toMatchObject({ provider: "claude-home", queuedTurnRuns: false });
    });

    test(`${name}: the owner app's own tap runs (control)`, async () => {
      expect(
        await launchFromSession("mobile", plannerSetup, { paidUsage, request: claim }),
      ).toMatchObject({ provider: "claude-work", queuedTurnRuns: true });
    });
  }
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

// Just after a daemon start (or in a folder not read yet) every enabled account's catalog is
// "loading" until its warm-up ends; bootstrap's readCatalog waits for the warm-up (wait: true).
/**
 * A loopback coordinator that answers the two admission reads a Host daemon makes for a launch
 * (profiles with the list, and settings with the account definitions bound to this server).
 * The daemon reads it through VORTEO_INSTALLATION_CLIENT_CONFIG, as the launcher configures it.
 */
async function startAdmissionStub(input: {
  binding: { installationId: string; serverId: string; environment: "host"; revision: number };
  preferences: Record<string, unknown>;
  library: ProfileLibrary | undefined;
  providers: Record<string, { label?: string }>;
  cwd: string;
  projectPolicy?: { accounts?: string[]; profileIds?: string[] };
  unbound?: string[];
}) {
  const token = "admission-stub-token";
  const reads: string[] = [];
  const providerDefinitions = Object.entries(input.providers)
    .filter(([id]) => !input.unbound?.includes(id))
    .map(([id, provider]) => ({
      id: `managed/${id}`,
      providerType: "claude",
      bindings: { [input.binding.serverId]: id },
      policy: { label: provider.label ?? id },
    }));
  const handler = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    reads.push(url.pathname);
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end();
      return;
    }
    const send = (body: unknown) =>
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    const identity = {
      installationId: input.binding.installationId,
      serverId: input.binding.serverId,
      environment: input.binding.environment,
    };
    if (url.pathname === "/api/installation/profiles/admission")
      return send({
        ...identity,
        preferences: input.preferences,
        ...(input.library && url.searchParams.get("profileLibrary") === "1"
          ? { profileLibrary: input.library }
          : {}),
      });
    if (url.pathname === "/api/installation/settings/admission")
      return send({
        ...identity,
        revision: input.binding.revision,
        installationInstructions: "",
        settings: {
          ...readInstallationSettings(
            MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } }),
          ),
          providerDefinitions,
          // A migrated installation: an empty shared skill list.
          skillLibrary: [],
          ...(input.projectPolicy
            ? {
                projectPolicies: {
                  [input.cwd]: {
                    ...(input.projectPolicy.accounts
                      ? { providerIds: input.projectPolicy.accounts.map((id) => `managed/${id}`) }
                      : {}),
                    ...(input.projectPolicy.profileIds
                      ? { profileIds: input.projectPolicy.profileIds }
                      : {}),
                  },
                },
              }
            : {}),
        },
      });
    response.writeHead(404).end();
  };
  // One server and one client config for the whole file: the daemon's admission readers are
  // created once per process from VORTEO_INSTALLATION_CLIENT_CONFIG and then kept, as in a daemon.
  const shared = await sharedAdmissionServer(token);
  shared.handler = handler;
  const previous = process.env.VORTEO_INSTALLATION_CLIENT_CONFIG;
  process.env.VORTEO_INSTALLATION_CLIENT_CONFIG = shared.clientConfig;
  return {
    reads,
    stop: async () => {
      shared.handler = null;
      if (previous === undefined) delete process.env.VORTEO_INSTALLATION_CLIENT_CONFIG;
      else process.env.VORTEO_INSTALLATION_CLIENT_CONFIG = previous;
    },
  };
}

let admissionServer:
  | {
      server: Server;
      clientConfig: string;
      handler: ((request: IncomingMessage, response: ServerResponse) => void) | null;
    }
  | undefined;

async function sharedAdmissionServer(token: string) {
  if (admissionServer) return admissionServer;
  const state: NonNullable<typeof admissionServer> = {
    server: createServer((request, response) => {
      if (state.handler) state.handler(request, response);
      else response.writeHead(503).end();
    }),
    clientConfig: path.join(mkdtempSync(path.join(tmpdir(), "admission-stub-")), "client.json"),
    handler: null,
  };
  await new Promise<void>((resolve) => state.server.listen(0, "127.0.0.1", resolve));
  const { port } = state.server.address() as { port: number };
  writeFileSync(
    state.clientConfig,
    JSON.stringify({ origin: `http://127.0.0.1:${port}`, token, kind: "host-agent" }),
  );
  admissionServer = state;
  return state;
}

afterAll(async () => {
  if (admissionServer)
    await new Promise<void>((resolve) => admissionServer!.server.close(() => resolve()));
});

function loadingEntry(provider: string) {
  return { ...entry(provider), status: "loading", models: [] };
}
function withCatalog(readProviders: () => Promise<unknown[]>): AccountOrderTurnOptions {
  return { ...turns, readProviders } as unknown as AccountOrderTurnOptions;
}

test("a catalog still loading at the launch is waited for, then the launch is routed", async () => {
  const asked: string[][] = [];
  const created = await launchFromSession("mobile", {
    ...plannerSetup,
    turns: withCatalog(async () => [loadingEntry("claude-work"), loadingEntry("claude-home")]),
    readCatalog: async ({ providers: wanted }) => {
      asked.push(wanted);
      await new Promise((resolve) => setTimeout(resolve, 50));
      return [entry("claude-work"), entry("claude-home")];
    },
  });
  // Work is out of Opus and Home has room, as soon as the catalogs are known.
  expect(created).toMatchObject({ provider: "claude-home", model: OPUS });
  expect(asked).toEqual([["claude-work", "claude-home"]]);
});

test("a catalog that never loads leaves the launch unrouted on the named account after the deadline", async () => {
  let catalogAsked!: () => void;
  const asked = new Promise<void>((resolve) => (catalogAsked = resolve));
  const infoLogged: unknown[][] = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const created = await launchFromSession(
      "mobile",
      {
        ...plannerSetup,
        turns: withCatalog(async () => [loadingEntry("claude-work"), loadingEntry("claude-home")]),
        readCatalog: () => {
          catalogAsked();
          return new Promise(() => {});
        },
      },
      {
        infoLogged,
        whileLaunching: async () => {
          await asked;
          await vi.advanceTimersByTimeAsync(PROFILE_ROUTE_DEADLINE_MS);
        },
      },
    );
    // Not a hold that says no account offers Opus: the app's account, as before profiles.
    expect(created).toMatchObject({ provider: "claude-work", model: OPUS });
    const skipped = infoLogged.find(([, message]) => String(message).includes("not routed"));
    expect(skipped?.[0]).toMatchObject({
      catalogLoading: ["claude-work", "claude-home"],
      waitedMs: PROFILE_ROUTE_DEADLINE_MS,
    });
  } finally {
    vi.useRealTimers();
  }
});

test("an account the profile cannot use, stuck loading, delays nothing", async () => {
  const asked: string[][] = [];
  const created = await launchFromSession("mobile", {
    ...plannerSetup,
    turns: {
      ...turns,
      store: {
        read: async (): Promise<AccountOrderReading> => ({
          kind: "stored",
          revision: 1,
          order: {
            version: 1,
            enabled: true,
            afterLast: "wait",
            rows: [
              { account: "codex-work" },
              { account: "claude-work" },
              { account: "claude-home" },
            ],
          },
        }),
      },
      getSettings: () => ({
        providers: { ...providers, "codex-work": { extends: "codex", label: "Codex" } },
      }),
      readProviders: async () => [
        { ...loadingEntry("codex-work"), models: [] },
        entry("claude-work"),
        entry("claude-home"),
      ],
    } as unknown as AccountOrderTurnOptions,
    readCatalog: async ({ providers: wanted }) => {
      asked.push(wanted);
      return new Promise(() => {});
    },
  });
  // Planner names only Claude: the Codex catalog is never waited for.
  expect(created).toMatchObject({ provider: "claude-home", model: OPUS });
  expect(asked).toEqual([]);
});

test("the create reply names the account and profile the launch ran on (what the app remembers)", async () => {
  // Routed: Work is out of Opus, so Home runs it, and the reply says so.
  const routed = await launchFromSession("mobile");
  expect(routed.replies).toEqual([
    { status: "agent_created", provider: "claude-home", profileId: plannerSetup.profileId },
  ]);
});

test("after the routing deadline the reply names the account the app named and the profile", async () => {
  let catalogAsked!: () => void;
  const asked = new Promise<void>((resolve) => (catalogAsked = resolve));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const unrouted = await launchFromSession(
      "mobile",
      {
        ...plannerSetup,
        turns: withCatalog(async () => [loadingEntry("claude-work"), loadingEntry("claude-home")]),
        readCatalog: () => {
          catalogAsked();
          return new Promise(() => {});
        },
      },
      {
        whileLaunching: async () => {
          await asked;
          await vi.advanceTimersByTimeAsync(PROFILE_ROUTE_DEADLINE_MS);
        },
      },
    );
    expect(unrouted.replies).toEqual([
      { status: "agent_created", provider: "claude-work", profileId: plannerSetup.profileId },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("a retry of an owner-picked launch is judged like the first, and the pick is never stored", async () => {
  // The app's retry resends the same message (same clientMessageId) with the owner's pick kept.
  // Work is out of Opus: the first try and its retry both hold on Work, never moving to Home.
  // Then Work has room again and the next retry runs there.
  let workOpusUsed = 100;
  const changing = {
    ...turns,
    readUsage: () => ({
      fetchedAt: iso(-1),
      providers: [claudeReading("claude-work", workOpusUsed), claudeReading("claude-home", 10)],
    }),
  } as unknown as AccountOrderTurnOptions;
  const outcome = (await launchFromSession(
    "mobile",
    { ...plannerSetup, turns: changing },
    {
      reportFailures: true,
      request: { accountChosenByOwner: true, clientMessageId: "msg-retry-1" },
      retries: [() => {}, () => (workOpusUsed = 10)],
    },
  )) as { created: number; replies: Array<Record<string, unknown>>; flagKept: boolean };
  expect(outcome.replies).toHaveLength(3);
  expect(outcome.replies[0]).toMatchObject({ status: "agent_create_failed" });
  expect(String(outcome.replies[0]!.error)).toContain("Work");
  expect(outcome.replies[1]).toEqual(outcome.replies[0]);
  expect(outcome.replies[2]).toEqual({
    status: "agent_created",
    provider: "claude-work",
    profileId: plannerSetup.profileId,
  });
  expect(outcome.created).toBe(1);
  expect(outcome.flagKept).toBe(false);
});

test("R-S2: the list reaches routing through installation admission, not the daemon's own config", async () => {
  // The daemon's config holds no list; only the admission answer carries it. Work is out of
  // Opus, so a routed launch runs on Home; without the list it would stay on Work.
  expect(await launchFromSession("mobile", plannerSetup, { viaAdmission: true })).toMatchObject({
    provider: "claude-home",
    model: OPUS,
  });
});

// ---------------------------------------------------------------------------------------------
// The money rule at the door (recheck, 11 December). "Chosen" = accountChosenByOwner on the
// request, or the profile entry names the account, or it is the installation's primary
// connection. An unchosen pay-per-use account never runs while a subscription of its type is
// configured here, whether or not the profile names models.
const moneyProviders = {
  ...providers,
  [GATEWAY]: { extends: "claude", label: "Studio", gateway: { plainHttp: true } },
};
function moneyTurns(workOpusUsed = 100): AccountOrderTurnOptions {
  return {
    ...turns,
    store: {
      read: async (): Promise<AccountOrderReading> => ({
        kind: "stored",
        revision: 1,
        order: {
          version: 1,
          enabled: true,
          afterLast: "wait",
          rows: [{ account: "claude-work" }, { account: "claude-home" }, { account: GATEWAY }],
        },
      }),
    },
    getSettings: () => ({ providers: moneyProviders }),
    readUsage: () => ({
      fetchedAt: iso(-1),
      providers: [claudeReading("claude-work", workOpusUsed), claudeReading("claude-home", 10)],
    }),
    readProviders: async () => [entry("claude-work"), entry("claude-home"), entry(GATEWAY)],
  } as unknown as AccountOrderTurnOptions;
}
/** A profile with no model of its own: it runs on the draft account's own model. */
const plain = withProfileModels(
  { id: "shared-profile/claude/plain", name: "Plain", provider: "claude" },
  [{ provider: "claude" }],
);
const inheritSetup = (extraSettings?: Record<string, unknown>): SessionSetup => ({
  turns: moneyTurns(),
  library: { ...library, profiles: [plain] },
  workflow: { id: "plain", name: "Plain" },
  profileId: plain.id,
  ...(extraSettings ? { extraSettings } : {}),
});
const modelsSetup = (workOpusUsed = 100): SessionSetup => ({
  ...plannerSetup,
  turns: moneyTurns(workOpusUsed),
});
const failureText = (outcome: unknown) =>
  JSON.stringify((outcome as { failures: unknown[] }).failures);

test("inherit profile on an unpicked gateway, a subscription configured: holds and says how to pay", async () => {
  const outcome = (await launchFromSession("mobile", inheritSetup(), {
    reportFailures: true,
    request: { provider: GATEWAY },
  })) as { created: number };
  expect(outcome.created).toBe(0);
  expect(failureText(outcome)).toContain(
    "Plain runs on the account's own model. Studio is pay-per-use. Pick Studio yourself to pay for it per use.",
  );
});

test("inherit profile on the gateway the owner picked: runs there", async () => {
  expect(
    await launchFromSession("mobile", inheritSetup(), {
      request: { provider: GATEWAY, accountChosenByOwner: true },
    }),
  ).toMatchObject({ provider: GATEWAY });
});

test("X1: inherit profile, unpicked, on the gateway that is the primary connection: holds", async () => {
  // The primary connection is where system threads start, not consent to bill the owner's own.
  const outcome = (await launchFromSession(
    "mobile",
    inheritSetup({ primaryConnection: { provider: GATEWAY } }),
    { reportFailures: true, request: { provider: GATEWAY } },
  )) as { created: number };
  expect(outcome.created).toBe(0);
  expect(failureText(outcome)).toContain("Pick Studio yourself to pay for it per use.");
});

test("X1: primary connection = the gateway, Work and Home out, unpicked: holds with the pick hint", async () => {
  const outOfOpus = {
    ...moneyTurns(100),
    // The daemon reads routing settings from the same config store as everything else.
    getSettings: () => ({ providers: moneyProviders, primaryConnection: { provider: GATEWAY } }),
    readUsage: () => ({
      fetchedAt: iso(-1),
      providers: [claudeReading("claude-work", 100), claudeReading("claude-home", 100)],
    }),
  } as unknown as AccountOrderTurnOptions;
  const outcome = (await launchFromSession(
    "mobile",
    {
      ...plannerSetup,
      turns: outOfOpus,
      extraSettings: { primaryConnection: { provider: GATEWAY } },
    },
    { reportFailures: true },
  )) as { created: number };
  expect(outcome.created).toBe(0);
  expect(failureText(outcome)).toContain("Pick Studio yourself to pay for it per use.");
});

test("X1: primary connection = the gateway, Home signed out, Work out, unpicked: holds", async () => {
  const signedOutHome = {
    ...moneyTurns(100),
    // The daemon reads routing settings from the same config store as everything else.
    getSettings: () => ({ providers: moneyProviders, primaryConnection: { provider: GATEWAY } }),
    readUsage: () => ({
      fetchedAt: iso(-1),
      providers: [
        claudeReading("claude-work", 100),
        { ...claudeReading("claude-home", 10), authRecovery: { instructions: "Sign in again." } },
      ],
    }),
  } as unknown as AccountOrderTurnOptions;
  const outcome = (await launchFromSession(
    "mobile",
    {
      ...plannerSetup,
      turns: signedOutHome,
      extraSettings: { primaryConnection: { provider: GATEWAY } },
    },
    { reportFailures: true },
  )) as { created: number };
  expect(outcome.created).toBe(0);
  expect(failureText(outcome)).toContain("Home is signed out");
  expect(failureText(outcome)).toContain("Pick Studio yourself to pay for it per use.");
});

test("inherit profile, unpicked gateway, the primary connection is a subscription: holds", async () => {
  const outcome = (await launchFromSession(
    "mobile",
    inheritSetup({ primaryConnection: { provider: "claude-home" } }),
    { reportFailures: true, request: { provider: GATEWAY } },
  )) as { created: number };
  expect(outcome.created).toBe(0);
  expect(failureText(outcome)).toContain("Studio is pay-per-use");
});

test("a profile with models, the gateway picked by the owner: runs on the gateway", async () => {
  expect(
    await launchFromSession("mobile", modelsSetup(), {
      request: { provider: GATEWAY, accountChosenByOwner: true },
    }),
  ).toMatchObject({ provider: GATEWAY, model: OPUS });
});

test("a profile with models, the gateway filled in but not picked: a subscription with room runs it", async () => {
  // Work is out of Opus, Home has room: Home, never the gateway.
  expect(
    await launchFromSession("mobile", modelsSetup(), { request: { provider: GATEWAY } }),
  ).toMatchObject({ provider: "claude-home", model: OPUS });
});

test("a flagged launch (for example the workspace default account) stays on its account", async () => {
  // Both have room; the order would pick Work; the flagged Home stays.
  expect(
    await launchFromSession("mobile", modelsSetup(10), {
      request: { provider: "claude-home", accountChosenByOwner: true },
    }),
  ).toMatchObject({ provider: "claude-home", model: OPUS });
  // Work, flagged, is out of Opus: the launch holds naming Work, never moving to Home.
  const held = (await launchFromSession("mobile", modelsSetup(100), {
    reportFailures: true,
    request: { provider: "claude-work", accountChosenByOwner: true },
  })) as { created: number };
  expect(held.created).toBe(0);
  expect(failureText(held)).toContain("Work is out");
});

// Project exclusions, read through installation admission as a real Host daemon reads them.
test("the project excludes Work, Work has room: routing skips it and runs on Home", async () => {
  expect(
    await launchFromSession(
      "mobile",
      { ...modelsSetup(10), projectPolicy: { accounts: ["claude-work"] } },
      { viaAdmission: true },
    ),
  ).toMatchObject({ provider: "claude-home", model: OPUS });
});

test("the project excludes every subscription: the gateway it allows runs", async () => {
  expect(
    await launchFromSession(
      "mobile",
      { ...modelsSetup(10), projectPolicy: { accounts: ["claude-work", "claude-home"] } },
      { viaAdmission: true },
    ),
  ).toMatchObject({ provider: GATEWAY, model: OPUS });
});

test("the owner picks an account the project excludes: the existing refusal, unchanged", async () => {
  const outcome = await launchFromSession(
    "mobile",
    { ...modelsSetup(10), projectPolicy: { accounts: ["claude-work"] } },
    {
      viaAdmission: true,
      reportFailures: true,
      request: { provider: "claude-work", accountChosenByOwner: true },
    },
  );
  expect(failureText(outcome)).toContain(
    "This project excludes the selected account. Change it in the project's settings under Exclusions.",
  );
});

test("the project excludes the profile: refused as today, before routing reads anything", async () => {
  const factsReads = { count: 0 };
  const outcome = await launchFromSession(
    "mobile",
    { ...modelsSetup(10), projectPolicy: { profileIds: [profilePolicyIdentity(planner.id)] } },
    { viaAdmission: true, reportFailures: true, factsReads },
  );
  expect(failureText(outcome)).toContain(
    "This project excludes the selected profile. Change it in the project's settings under Exclusions.",
  );
  expect(factsReads.count).toBe(0);
});

// ---------------------------------------------------------------------------------------------
// F1 to F3 (11 December): an account the owner pressed that is turned off, signed out or no
// longer configured is refused with its real cause, naming it; no launch, never another account.
// Measured before the fix (6fed01567): profiles-fix-r2-2026-12-11/logs/probe-removed-gateway.result.txt
function pressedGatewaySettings(state: "off" | "removed" | "signed-out") {
  if (state === "removed") return providers;
  if (state === "off")
    return { ...moneyProviders, [GATEWAY]: { ...moneyProviders[GATEWAY], enabled: false } };
  return moneyProviders;
}
function pressedGatewayEntries(state: "off" | "removed" | "signed-out") {
  if (state === "removed") return [];
  if (state === "off")
    return [{ ...entry(GATEWAY), enabled: false, status: "unavailable", models: [] }];
  return [entry(GATEWAY)];
}
function pressedGatewayTurns(state: "off" | "removed" | "signed-out"): AccountOrderTurnOptions {
  const signedOut =
    state === "signed-out"
      ? [{ ...claudeReading(GATEWAY, 10), authRecovery: { instructions: "Sign in again." } }]
      : [];
  return {
    ...moneyTurns(100),
    getSettings: () => ({ providers: pressedGatewaySettings(state) }),
    readUsage: () => ({
      fetchedAt: iso(-1),
      providers: [
        claudeReading("claude-work", 100),
        claudeReading("claude-home", 10),
        ...signedOut,
      ],
    }),
    readProviders: async () => [
      entry("claude-work"),
      entry("claude-home"),
      ...pressedGatewayEntries(state),
    ],
  } as unknown as AccountOrderTurnOptions;
}

async function pressGateway(state: "off" | "removed" | "signed-out", kind: "models" | "inherit") {
  const base = kind === "models" ? modelsSetup() : inheritSetup();
  const turnsFor = pressedGatewayTurns(state);
  // The daemon's own settings take their accounts from these too (removed or turned off there).
  const setup: SessionSetup = { ...base, turns: turnsFor };
  return (await launchFromSession("mobile", setup, {
    reportFailures: true,
    request: { provider: GATEWAY, accountChosenByOwner: true },
    ...(state === "removed" ? { unregistered: [GATEWAY] } : {}),
  })) as { created: number; replies: Array<Record<string, unknown>> };
}

test("F1: a pressed gateway that is turned off, profile with models: refused, named, no launch", async () => {
  const outcome = await pressGateway("off", "models");
  expect(outcome.created).toBe(0);
  expect(outcome.replies).toEqual([
    { status: "agent_create_failed", error: "Studio is turned off." },
  ]);
});

test("F2: a pressed gateway that is turned off, profile with no model: refused, never launched", async () => {
  const outcome = await pressGateway("off", "inherit");
  expect(outcome.created).toBe(0);
  expect(outcome.replies).toEqual([
    { status: "agent_create_failed", error: "Studio is turned off." },
  ]);
});

test("F3: a pressed gateway removed since the draft opened, profile with models: refused by name", async () => {
  const outcome = await pressGateway("removed", "models");
  expect(outcome.created).toBe(0);
  // A removed account has no label left on this daemon, so its id names it
  // (KNOWN-LIMITATION(removed-account-named-by-id)).
  expect(outcome.replies).toEqual([
    {
      status: "agent_create_failed",
      error: `The account you picked (${GATEWAY}) isn't available any more. Pick another account.`,
    },
  ]);
});

test("F3: a pressed gateway removed since the draft opened, profile with no model: refused by name", async () => {
  const outcome = await pressGateway("removed", "inherit");
  expect(outcome.created).toBe(0);
  expect(outcome.replies).toEqual([
    {
      status: "agent_create_failed",
      error: `The account you picked (${GATEWAY}) isn't available any more. Pick another account.`,
    },
  ]);
});

test("F1: a pressed gateway that is signed out: refused, named, no launch", async () => {
  const outcome = await pressGateway("signed-out", "models");
  expect(outcome.created).toBe(0);
  expect(outcome.replies).toEqual([
    { status: "agent_create_failed", error: "Studio is signed out." },
  ]);
});

// F1 follow-up (reviewer, final pass): an account with no settings entry exists when the daemon
// has a client registered for it, as plugin-provided providers (Antigravity) do; only an account
// with neither an entry nor a client is refused as gone.
test("a plugin-provided account with no settings entry launches, as it does today", async () => {
  const created = await launchFromSession("mobile", plannerSetup, {
    request: { provider: "antigravity", withoutProfile: true },
  });
  expect(created).toMatchObject({ provider: "antigravity" });
});

test("a removed gateway, neither in settings nor registered, is still refused by name", async () => {
  const outcome = (await launchFromSession(
    "mobile",
    { ...inheritSetup(), turns: pressedGatewayTurns("removed") },
    {
      reportFailures: true,
      unregistered: [GATEWAY],
      request: { provider: GATEWAY, accountChosenByOwner: true },
    },
  )) as { created: number; replies: Array<Record<string, unknown>> };
  expect(outcome.created).toBe(0);
  expect(outcome.replies).toEqual([
    {
      status: "agent_create_failed",
      error: `The account you picked (${GATEWAY}) isn't available any more. Pick another account.`,
    },
  ]);
});

// Gate finding (final gate, 11 December): an unnamed gateway still loading beside a configured
// subscription of its type must not leave the launch unrouted; under the literal rule it could
// never run unchosen, so the launch holds and says how to use the gateway on purpose.
test("a loading gateway beside a configured subscription: holds with the pick hint, not unrouted", async () => {
  const outOfOpusGatewayLoading = {
    ...moneyTurns(100),
    readUsage: () => ({
      fetchedAt: iso(-1),
      providers: [claudeReading("claude-work", 100), claudeReading("claude-home", 100)],
    }),
    readProviders: async () => [
      entry("claude-work"),
      entry("claude-home"),
      { ...entry(GATEWAY), status: "loading", models: [] },
    ],
  } as unknown as AccountOrderTurnOptions;
  const outcome = (await launchFromSession(
    "mobile",
    { ...plannerSetup, turns: outOfOpusGatewayLoading },
    { reportFailures: true },
  )) as { created: number; replies: Array<Record<string, unknown>> };
  expect(outcome.created).toBe(0);
  expect(failureText(outcome)).toContain("Work and Home are out");
  expect(failureText(outcome)).toContain(
    "Studio is still loading and is pay-per-use; pick it yourself to use it.",
  );
});

test("subscriptions ready without the model, the gateway still loading: says exactly that", async () => {
  // Loading is not "doesn't offer": the subscriptions that lack the model are named, and the
  // gateway is said to be still loading (coordinator, 11 December).
  const lackOpusGatewayLoading = {
    ...moneyTurns(10),
    readProviders: async () => [
      { ...entry("claude-work"), models: [{ provider: "claude-work", id: SONNET, label: SONNET }] },
      { ...entry("claude-home"), models: [{ provider: "claude-home", id: SONNET, label: SONNET }] },
      { ...entry(GATEWAY), status: "loading", models: [] },
    ],
  } as unknown as AccountOrderTurnOptions;
  const outcome = (await launchFromSession(
    "mobile",
    { ...plannerSetup, turns: lackOpusGatewayLoading },
    { reportFailures: true },
  )) as { created: number; replies: Array<Record<string, unknown>> };
  expect(outcome.created).toBe(0);
  expect(outcome.replies).toEqual([
    {
      status: "agent_create_failed",
      error: `No account can run Planner right now. ${OPUS}: Work and Home don't offer it. Studio is still loading and is pay-per-use; pick it yourself to use it.`,
    },
  ]);
});

// Gate finding (final gate, 11 December): an installation daemon's own built-in provider entries
// (claude, codex, …) sit in its account order but the installation never binds them, so a launch
// there is refused. Routing on an installation daemon considers only the accounts bound for it.
test("installation: an unbound built-in entry is never routed to; signed-out subscriptions hold", async () => {
  const withBuiltin = { ...moneyProviders, claude: { label: "Claude" } };
  const signedOutWithBuiltin = {
    ...moneyTurns(10),
    store: {
      read: async (): Promise<AccountOrderReading> => ({
        kind: "stored",
        revision: 1,
        order: {
          version: 1,
          enabled: true,
          afterLast: "wait",
          rows: [
            { account: "claude-work" },
            { account: "claude-home" },
            { account: "claude" },
            { account: GATEWAY },
          ],
        },
      }),
    },
    getSettings: () => ({ providers: withBuiltin }),
    readUsage: () => ({
      fetchedAt: iso(-1),
      providers: [
        { ...claudeReading("claude-work", 10), authRecovery: { instructions: "Sign in again." } },
        { ...claudeReading("claude-home", 10), authRecovery: { instructions: "Sign in again." } },
      ],
    }),
    readProviders: async () => [
      entry("claude-work"),
      entry("claude-home"),
      entry("claude"),
      entry(GATEWAY),
    ],
  } as unknown as AccountOrderTurnOptions;
  const outcome = (await launchFromSession(
    "mobile",
    { ...plannerSetup, turns: signedOutWithBuiltin, unbound: ["claude"] },
    { viaAdmission: true, reportFailures: true },
  )) as { created: number; replies: Array<Record<string, unknown>> };
  expect(outcome.created).toBe(0);
  expect(failureText(outcome)).toContain("Work and Home are signed out");
  expect(failureText(outcome)).toContain("Pick Studio yourself to pay for it per use.");
  expect(failureText(outcome)).not.toContain("Claude");
});

test("standalone daemon (no installation): every account counts, as before", async () => {
  // No installation binding, so no admission read and no bound list: the built-in entry is an
  // ordinary account here and routing uses it like any other.
  const builtinFirst = {
    ...moneyTurns(100),
    store: {
      read: async (): Promise<AccountOrderReading> => ({
        kind: "stored",
        revision: 1,
        order: {
          version: 1,
          enabled: true,
          afterLast: "wait",
          rows: [{ account: "claude" }, { account: "claude-work" }],
        },
      }),
    },
    getSettings: () => ({ providers: { ...providers, claude: { label: "Claude" } } }),
    readUsage: () => ({
      fetchedAt: iso(-1),
      providers: [claudeReading("claude", 10), claudeReading("claude-work", 100)],
    }),
    readProviders: async () => [entry("claude"), entry("claude-work")],
  } as unknown as AccountOrderTurnOptions;
  expect(await launchFromSession("mobile", { ...plannerSetup, turns: builtinFirst })).toMatchObject(
    { provider: "claude", model: OPUS },
  );
});

// ---------------------------------------------------------------------------------------------
// Paused gateways. While the coordinator's saved gateways are paused
// (their definitions file was unreadable at its start), the installation binds no gateway here,
// but the daemon still has the gateway's client and settings entry (its key is kept). A launch
// must not run on it, and the hold must say what is true: not set up right now, not removed.
const PAUSED_GATEWAY_TEXT =
  "Studio isn't set up on this installation right now. Pick another account. If its gateway settings were just restored, restart Vorteo.";

async function pressPausedGateway(setup: SessionSetup) {
  return (await launchFromSession(
    "mobile",
    { ...setup, unbound: [GATEWAY] },
    {
      viaAdmission: true,
      reportFailures: true,
      request: { provider: GATEWAY, accountChosenByOwner: true },
    },
  )) as { created: number; replies: Array<Record<string, unknown>> };
}

test("paused gateway pressed, profile with models: holds, says it isn't set up right now", async () => {
  const outcome = await pressPausedGateway(modelsSetup());
  expect(outcome.created).toBe(0);
  expect(outcome.replies).toEqual([{ status: "agent_create_failed", error: PAUSED_GATEWAY_TEXT }]);
});

test("paused gateway pressed, profile with no model: holds, says it isn't set up right now", async () => {
  const outcome = await pressPausedGateway(inheritSetup());
  expect(outcome.created).toBe(0);
  expect(outcome.replies).toEqual([{ status: "agent_create_failed", error: PAUSED_GATEWAY_TEXT }]);
});

test("paused gateway as the draft's account, profile with no model: the hint doesn't send him to it", async () => {
  const outcome = (await launchFromSession(
    "mobile",
    { ...inheritSetup(), unbound: [GATEWAY] },
    { viaAdmission: true, reportFailures: true, request: { provider: GATEWAY } },
  )) as { created: number };
  expect(outcome.created).toBe(0);
  expect(failureText(outcome)).toContain(
    `Plain runs on the account's own model. ${PAUSED_GATEWAY_TEXT}`,
  );
  expect(failureText(outcome)).not.toContain("Pick Studio yourself");
});

test("a removed gateway through admission, neither in settings nor registered: the old message", async () => {
  const outcome = (await launchFromSession(
    "mobile",
    { ...inheritSetup(), turns: pressedGatewayTurns("removed"), unbound: [GATEWAY] },
    {
      viaAdmission: true,
      reportFailures: true,
      unregistered: [GATEWAY],
      request: { provider: GATEWAY, accountChosenByOwner: true },
    },
  )) as { created: number; replies: Array<Record<string, unknown>> };
  expect(outcome.created).toBe(0);
  expect(outcome.replies).toEqual([
    {
      status: "agent_create_failed",
      error: `The account you picked (${GATEWAY}) isn't available any more. Pick another account.`,
    },
  ]);
});

// Review N1: a launch that carries no profile cannot run on a paused
// gateway's kept key either. The installation's provider admission refuses an account the
// installation does not bind on this server, before anything launches.
test("paused gateway, a create with no profile: refused by provider admission, nothing launched", async () => {
  const outcome = (await launchFromSession(
    "mobile",
    { ...inheritSetup(), unbound: [GATEWAY] },
    {
      viaAdmission: true,
      reportFailures: true,
      request: { provider: GATEWAY, withoutProfile: true },
    },
  )) as { created: number; replies: Array<Record<string, unknown>> };
  expect(outcome.created).toBe(0);
  expect(outcome.replies).toEqual([
    {
      status: "agent_create_failed",
      error: "The provider needs a unique shared catalog binding in this environment.",
    },
  ]);
});
