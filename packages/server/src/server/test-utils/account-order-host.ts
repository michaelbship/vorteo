import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { vi } from "vitest";
import {
  ProviderUsageService,
  type ProviderUsageListResult,
} from "../../services/quota-fetcher/service.js";
import type { AgentClient, AgentModelDefinition } from "../agent/agent-sdk-types.js";
import { buildThinkingOptions } from "../agent/providers/claude/model-manifest.js";
import { DaemonClient } from "./daemon-client.js";
import {
  createTestAgentClient,
  createTestAgentClients,
  type TestAgentClientOptions,
} from "./fake-agent-client.js";
import { createTestPaseoDaemon } from "./paseo-daemon.js";

export const ACCOUNT_ORDER_FIXTURE_MODEL = "claude-opus-4-6";

interface FixtureQuota {
  homeRemaining: number;
  studioRemaining: number;
  /** Spare's extra usage; on by default, which makes it a paid route. */
  spareExtraUsage?: "Enabled" | "Disabled";
}

/** Synthetic Max readings with extra usage off; the test sets each account's remaining share. */
function fixtureUsage(
  { homeRemaining, studioRemaining, spareExtraUsage = "Enabled" }: FixtureQuota,
  now: number,
): ProviderUsageListResult {
  const fetchedAt = new Date(now).toISOString();
  const resetsAt = new Date(now + 90 * 60_000).toISOString();
  const accounts = [
    { providerId: "claude", displayName: "Home", remainingPct: homeRemaining },
    { providerId: "claude-studio", displayName: "Studio", remainingPct: studioRemaining },
    // Extra usage on makes Spare a paid route: never a move destination.
    {
      providerId: "claude-spare",
      displayName: "Spare",
      remainingPct: 60,
      extraUsage: spareExtraUsage,
    },
  ];
  return {
    fetchedAt,
    providers: accounts.map(({ providerId, displayName, remainingPct, extraUsage }) => ({
      providerId,
      displayName,
      status: "available",
      planLabel: "Max 20x",
      fetchedAt,
      windows: [{ id: "weekly", label: "Weekly", remainingPct, resetsAt }],
      details: [{ id: "extra_usage", label: "Extra usage", value: extraUsage ?? "Disabled" }],
    })),
  };
}

/**
 * Like the usage cache, one sample with its own time until the test changes a reading; each read
 * still gets a new copy.
 */
function fixtureSamples(quota: FixtureQuota): () => ProviderUsageListResult {
  let readings = "";
  let stampedAt = 0;
  return () => {
    const current = JSON.stringify(quota);
    if (current !== readings) {
      readings = current;
      stampedAt = Math.max(Date.now(), stampedAt + 1);
    }
    return fixtureUsage(quota, stampedAt);
  };
}

/** Both fake accounts advertise the same exact model, so a move keeps the thread's model. */
function advertiseFixtureModel(client: AgentClient, modelSpec: AgentModelDefinition) {
  client.resolveCreateConfig = ({ requestedMode, featureValues }) => ({
    modeId: requestedMode,
    featureValues,
  });
  client.listFeatures = async (config) => [
    {
      type: "toggle",
      id: "test_feature",
      label: "Test feature",
      value: config.featureValues?.test_feature === true,
    },
  ];
  const fetchDefaultCatalog = client.fetchCatalog.bind(client);
  client.fetchCatalog = async (options) => ({
    ...(await fetchDefaultCatalog(options)),
    models: [{ ...modelSpec, provider: client.provider, label: "Fixture Opus", isDefault: true }],
  });
}

/**
 * A Claude account as Settings connects it: a web sign-in with its own config folder and no
 * `installationAccountId`, which connected accounts never carry.
 */
function fixtureBinding(fixtureRoot: string, label: string) {
  return {
    label,
    env: { VORTEO_CLAUDE_SIGN_IN: "full", CLAUDE_CONFIG_DIR: path.join(fixtureRoot, label) },
  };
}

/**
 * An isolated Host with two synthetic Claude subscriptions, Home then Studio in the owner's
 * order, and an owner browser connected over the real WebSocket. The thread starts on Home.
 */
export async function startAccountOrderHost(
  options: {
    studio?: TestAgentClientOptions;
    /** Adds Spare, a paid account, last in the order. */
    spare?: TestAgentClientOptions;
  } = {},
) {
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), "account-order-host-demo-"));
  const workspace = path.join(fixtureRoot, "workspace");
  const staticDir = path.join(fixtureRoot, "static");
  await Promise.all([mkdir(workspace), mkdir(staticDir)]);
  const model = ACCOUNT_ORDER_FIXTURE_MODEL;
  const modelSpec: AgentModelDefinition = {
    provider: "claude",
    id: model,
    label: "Opus 5.5",
    description: "Opus 5.5 · Latest release",
    isDefault: true,
    contextWindowMaxTokens: 1_000_000,
    thinkingOptions: buildThinkingOptions(
      ["low", "medium", "high", "xhigh", "max"],
      false,
      "medium",
    ),
    defaultThinkingOptionId: "medium",
  };
  const quota: FixtureQuota = { homeRemaining: 5, studioRemaining: 30 };
  const sample = fixtureSamples(quota);
  vi.spyOn(ProviderUsageService.prototype, "peekCachedUsage").mockImplementation(sample);
  vi.spyOn(ProviderUsageService.prototype, "listUsage").mockImplementation(async () => sample());
  const home = createTestAgentClient("claude", { supportsMcpServers: true });
  const studio = createTestAgentClient("claude-studio", {
    supportsMcpServers: true,
    ...options.studio,
  });
  advertiseFixtureModel(home, modelSpec);
  advertiseFixtureModel(studio, modelSpec);
  const spare = options.spare
    ? createTestAgentClient("claude-spare", { supportsMcpServers: true, ...options.spare })
    : null;
  if (spare) advertiseFixtureModel(spare, modelSpec);
  let host: Awaited<ReturnType<typeof createTestPaseoDaemon>> | undefined;
  let browser: DaemonClient | undefined;
  const close = async () => {
    await browser?.close();
    await host?.close();
    vi.restoreAllMocks();
    await rm(fixtureRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    host = await createTestPaseoDaemon({
      paseoHomeRoot: fixtureRoot,
      staticDir,
      cleanup: false,
      mcpEnabled: false,
      pluginsEnabled: false,
      agentClients: {
        ...createTestAgentClients(),
        claude: home,
        "claude-studio": studio,
        ...(spare ? { "claude-spare": spare } : {}),
      },
      providerOverrides: {
        codex: { enabled: false },
        copilot: { enabled: false },
        opencode: { enabled: false },
        pi: { enabled: false },
        omp: { enabled: false },
        // The Settings order: family rank, then each account's place over 100.
        claude: { ...fixtureBinding(fixtureRoot, "Home"), order: 0 },
        "claude-studio": {
          ...fixtureBinding(fixtureRoot, "Studio"),
          extends: "claude",
          order: 0.01,
        },
        ...(spare
          ? {
              "claude-spare": {
                ...fixtureBinding(fixtureRoot, "Spare"),
                extends: "claude",
                order: 0.02,
              },
            }
          : {}),
      },
    });
    browser = new DaemonClient({
      url: `ws://127.0.0.1:${host.port}/ws`,
      clientType: "browser",
      reconnect: { enabled: false },
    });
    await browser.connect();
    await browser.fetchAgents({ subscribe: {} });
    // The shared "Move in order" setting, as a coordinator projects it.
    await browser.patchDaemonConfig({
      accountOrderMoves: { enabled: true, afterLast: "wait" },
    });
    await browser.refreshProvidersSnapshot({
      cwd: workspace,
      providers: ["claude", "claude-studio", ...(spare ? ["claude-spare"] : [])],
    });
    const agent = await browser.createAgent({
      provider: "claude",
      cwd: workspace,
      title: "Fixture account move",
      modeId: "default",
      model,
    });
    return { host, browser, agent, quota, workspace, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function homeRemainingSeenByOwner(browser: DaemonClient) {
  const { providers } = await browser.listProviderUsage();
  return providers.find((row) => row.providerId === "claude")?.windows[0]?.remainingPct;
}

/** Where the move marker and the latest reply sit in the thread's returned timeline. */
export async function timelineOrder(browser: DaemonClient, agentId: string) {
  const items = (await browser.fetchAgentTimeline(agentId)).entries.map(({ item }) => item);
  const markerIndex = items.findIndex(({ type }) => type === "profile_switch");
  const reply = items.findLast((item) => item.type === "assistant_message");
  return { markerIndex, replyIndex: reply ? items.indexOf(reply) : -1, reply };
}
