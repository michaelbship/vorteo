import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import {
  ProviderUsageService,
  type ProviderUsageListResult,
} from "../services/quota-fetcher/service.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { AgentClient, AgentModelDefinition } from "./agent/agent-sdk-types.js";
import { getClaudeManifestModels } from "./agent/providers/claude/model-manifest.js";
import { DaemonClient } from "./test-utils/daemon-client.js";
import { createTestAgentClient, createTestAgentClients } from "./test-utils/fake-agent-client.js";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";

const HOME_ID = "11111111-1111-4111-8111-111111111111";
const STUDIO_ID = "22222222-2222-4222-8222-222222222222";
const MODEL = "claude-opus-4-6";
const ACCOUNTS = [
  { providerId: "claude", displayName: "Home" },
  { providerId: "claude-studio", displayName: "Studio" },
];

/** Synthetic Max readings with extra usage off; only Home's remaining share changes. */
function fixtureUsage(homeRemaining: number): ProviderUsageListResult {
  const now = Date.now();
  const fetchedAt = new Date(now).toISOString();
  const resetsAt = new Date(now + 90 * 60_000).toISOString();
  return {
    fetchedAt,
    providers: ACCOUNTS.map(({ providerId, displayName }, index) => ({
      providerId,
      displayName,
      status: "available",
      planLabel: "Max 20x",
      fetchedAt,
      windows: [
        { id: "weekly", label: "Weekly", remainingPct: index === 0 ? homeRemaining : 30, resetsAt },
      ],
      details: [{ id: "extra_usage", label: "Extra usage", value: "Disabled" }],
    })),
  };
}

/** Both fake accounts advertise the same exact model, so the move keeps the thread's model. */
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

function fixtureBinding(fixtureRoot: string, id: string, label: string) {
  return {
    installationAccountId: id,
    label,
    env: { VORTEO_CLAUDE_SIGN_IN: "full", CLAUDE_CONFIG_DIR: path.join(fixtureRoot, label) },
  };
}

async function homeRemainingSeenByOwner(browser: DaemonClient) {
  const { providers } = await browser.listProviderUsage();
  return providers.find((row) => row.providerId === "claude")?.windows[0]?.remainingPct;
}

async function timelineOrder(browser: DaemonClient, agentId: string) {
  const items = (await browser.fetchAgentTimeline(agentId)).entries.map(({ item }) => item);
  const markerIndex = items.findIndex(({ type }) => type === "profile_switch");
  const reply = items.find((item) => item.type === "assistant_message");
  return { markerIndex, replyIndex: reply ? items.indexOf(reply) : -1, reply };
}

test.each(["queued", "scheduled"] as const)(
  "isolated Host admits the %s turn on Studio",
  async (kind) => {
    const fixtureRoot = await mkdtemp(path.join(tmpdir(), "account-order-host-demo-"));
    const workspace = path.join(fixtureRoot, "workspace");
    const staticDir = path.join(fixtureRoot, "static");
    await Promise.all([mkdir(workspace), mkdir(staticDir)]);
    const modelSpec = getClaudeManifestModels().find(({ id }) => id === MODEL);
    if (!modelSpec) throw new Error("Fixture model is no longer in the local Claude manifest");
    let homeRemaining = 5;
    let readBeforeReply: (() => ReturnType<AgentStorage["get"]>) | undefined;
    let recordBeforeReply: ReturnType<AgentStorage["get"]> | undefined;

    vi.spyOn(ProviderUsageService.prototype, "peekCachedUsage").mockImplementation(() =>
      fixtureUsage(homeRemaining),
    );
    vi.spyOn(ProviderUsageService.prototype, "listUsage").mockImplementation(async () =>
      fixtureUsage(homeRemaining),
    );
    const home = createTestAgentClient("claude", { supportsMcpServers: true });
    const studio = createTestAgentClient("claude-studio", {
      supportsMcpServers: true,
      onStartTurn: () => {
        recordBeforeReply = readBeforeReply?.();
      },
    });
    advertiseFixtureModel(home, modelSpec);
    advertiseFixtureModel(studio, modelSpec);
    let host: Awaited<ReturnType<typeof createTestPaseoDaemon>> | undefined;
    let browser: DaemonClient | undefined;
    try {
      host = await createTestPaseoDaemon({
        paseoHomeRoot: fixtureRoot,
        staticDir,
        cleanup: false,
        mcpEnabled: false,
        pluginsEnabled: false,
        agentClients: { ...createTestAgentClients(), claude: home, "claude-studio": studio },
        providerOverrides: {
          codex: { enabled: false },
          copilot: { enabled: false },
          opencode: { enabled: false },
          pi: { enabled: false },
          omp: { enabled: false },
          claude: fixtureBinding(fixtureRoot, HOME_ID, "Home"),
          "claude-studio": {
            ...fixtureBinding(fixtureRoot, STUDIO_ID, "Studio"),
            extends: "claude",
          },
        },
      });
      browser = new DaemonClient({
        url: `ws://127.0.0.1:${host.port}/ws`,
        clientType: "browser",
        reconnect: { enabled: false },
      });
      await browser.connect();
      await browser.fetchAgents({ subscribe: {} });
      await browser.setAccountOrder(
        {
          version: 1,
          enabled: true,
          rows: [
            { account: `installation-account/${HOME_ID}` },
            { account: `installation-account/${STUDIO_ID}` },
          ],
          afterLast: "wait",
        },
        null,
      );
      await browser.refreshProvidersSnapshot({
        cwd: workspace,
        providers: ["claude", "claude-studio"],
      });
      const agent = await browser.createAgent({
        provider: "claude",
        cwd: workspace,
        title: "Fixture account move",
        modeId: "default",
        model: MODEL,
      });
      expect(await homeRemainingSeenByOwner(browser)).toBe(5);
      homeRemaining = 0;
      expect(await homeRemainingSeenByOwner(browser)).toBe(0);
      console.log("[fixture quota] Home: 5% → 0% remaining. Studio: 30% remaining.");

      const manager = host.daemon.agentManager;
      const storage = host.daemon.agentStorage;
      readBeforeReply = () => storage.get(agent.id);
      if (kind === "queued") {
        await browser.mutateMessageQueue(agent.id, {
          kind: "enqueue",
          operationId: "fixture-enqueue",
          messageId: "fixture-message",
          text: "Continue the fixture task.",
          attachments: [],
        });
      } else {
        // A closed thread proves the schedule path covers restored threads too.
        await manager.closeAgent(agent.id);
        await manager.flush();
        expect(manager.getAgent(agent.id)).toBeNull();
        await browser.scheduleCreate({
          prompt: "Continue the fixture task.",
          cadence: { type: "cron", expression: "0 * * * *", timezone: "UTC" },
          target: { type: "agent", agentId: agent.id },
          maxRuns: 1,
          runOnCreate: true,
        });
      }
      await vi.waitFor(
        () => {
          expect(manager.getAgent(agent.id)?.provider).toBe("claude-studio");
          expect(recordBeforeReply).toBeInstanceOf(Promise);
        },
        { timeout: 3500 },
      );
      const switched = await recordBeforeReply;
      expect(switched).toMatchObject({
        provider: "claude-studio",
        profileSwitches: [
          {
            marker: {
              reason: "auto",
              from: { provider: "claude" },
              to: { provider: "claude-studio" },
            },
          },
        ],
      });
      const reason = switched?.journal?.at(-1)?.text;
      expect(reason).toContain("Home reached its usage limit");
      console.log(`[actual switch record, synthetic accounts] ${reason}`);

      await manager.waitForAgentEvent(agent.id);
      await manager.flush();
      const { markerIndex, replyIndex, reply } = await timelineOrder(browser, agent.id);
      expect(markerIndex).toBeGreaterThanOrEqual(0);
      expect(replyIndex).toBeGreaterThan(markerIndex);
      if (reply?.type !== "assistant_message") throw new Error("Missing synthetic reply");
      console.log(`[simulated Studio reply] ${reply.text}`);
    } finally {
      await browser?.close();
      await host?.close();
      vi.restoreAllMocks();
      await rm(fixtureRoot, { force: true, recursive: true });
    }
  },
);
