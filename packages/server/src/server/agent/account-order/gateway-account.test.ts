import { describe, expect, it } from "vitest";
import type { AccountOrder } from "@getpaseo/protocol/account-order";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { getClaudeManifestModels } from "../providers/claude/model-manifest.js";
import { judgeEndOfOrder, type AccountOrderTurnOptions } from "./owner-send.js";
import { readSharedAccountOrder } from "./shared-order.js";
import { readAccountOrderStatus } from "./status.js";

// A model gateway account as the gateway branch projects it to a daemon: it extends claude and
// carries the `gateway` mark. The worst case is used: it also has an account ID and a full
// sign-in environment, so only the gateway mark keeps it from counting as a direct sign-in.

const NOW = Date.parse("2026-12-10T20:00:00.000Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const MODEL = getClaudeManifestModels()[0]!.id;
const GATEWAY = "gateway-account-71fca551-79a4-4af9-b9e6-9ec7222f9e1d";

function full(id: string, label: string, order: number) {
  return {
    extends: "claude",
    installationAccountId: id,
    label,
    order,
    env: { VORTEO_CLAUDE_SIGN_IN: "full", CLAUDE_CONFIG_DIR: `/tmp/fixture/${label}` },
  };
}

function settings(afterLast: "ask" | "wait"): MutableDaemonConfig {
  return {
    mcp: { injectIntoAgents: false },
    browserTools: { enabled: false },
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    accountOrderMoves: { enabled: true, afterLast },
    providers: {
      "claude-home": full("11111111-1111-4111-8111-111111111111", "Home", 0),
      // The gateway sits second in the Claude family, before Studio.
      [GATEWAY]: {
        ...full("22222222-2222-4222-8222-222222222222", "Model gateway", 0.01),
        gateway: { plainHttp: true },
      },
      "claude-studio": full("33333333-3333-4333-8333-333333333333", "Studio", 0.02),
    },
  } as MutableDaemonConfig;
}

function measured(providerId: string, remainingPct: number) {
  return {
    providerId,
    displayName: providerId,
    status: "available",
    planLabel: "Max 20x",
    fetchedAt: at(-1),
    windows: [{ id: "weekly", label: "Weekly", remainingPct, resetsAt: at(20 * 60) }],
    details: [{ id: "extra_usage", label: "Extra usage", value: "Disabled" }],
  };
}

function options(config: MutableDaemonConfig, studioRemaining: number): AccountOrderTurnOptions {
  const thread = {
    id: "held",
    provider: "claude-home",
    cwd: "/tmp/fixture/workspace",
    lifecycle: "idle",
    pendingPermissions: new Map(),
    runtimeInfo: { model: MODEL },
    config: { model: MODEL },
    profileSwitches: [],
  };
  return {
    store: { read: async () => readSharedAccountOrder(config) },
    getSettings: () => config,
    // Even a gateway reading that looks like a measured plan with plenty of room grants nothing.
    readUsage: () => ({
      fetchedAt: at(-1),
      providers: [
        measured("claude-home", 0),
        measured(GATEWAY, 90),
        measured("claude-studio", studioRemaining),
      ],
    }),
    readProviders: async () =>
      ["claude-home", GATEWAY, "claude-studio"].map((provider) => ({
        provider,
        enabled: true,
        status: "ready",
        models: [{ id: MODEL }],
      })),
    switchDependencies: {
      agentManager: {
        listAgents: () => [thread],
        getAgent: (id: string) => (id === "held" ? thread : null),
        hasInFlightRun: () => false,
        isAccountQuotaAllowed: async () => ({ allowed: true }),
      },
      agentStorage: { get: async () => null },
    },
    now: () => NOW,
  } as unknown as AccountOrderTurnOptions;
}

describe("a model gateway account in the one account order", () => {
  it("keeps its place in the family but is never where threads move automatically", async () => {
    const config = settings("wait");
    const order: AccountOrder | null =
      readSharedAccountOrder(config).kind === "stored"
        ? readSharedAccountOrder(config).order
        : null;
    expect(order?.rows.map(({ account }) => account)).toEqual([
      "claude-home",
      GATEWAY,
      "claude-studio",
    ]);
    const status = await readAccountOrderStatus(options(config, 60), MODEL);
    const gateway = status.rows.find((row) => row.providerId === GATEWAY);
    expect(gateway).toMatchObject({ movable: false, eligible: false, reason: "unsupported" });
    // Home is out; the next account with room skips the gateway and is Studio.
    expect(status.now).toBe("claude-studio");
  });

  it("is offered under Ask me as a manual choice that says it may cost money", async () => {
    const verdict = await judgeEndOfOrder(options(settings("ask"), 0), "held");
    expect(verdict.held).toBe(true);
    expect(verdict.choices).toEqual([
      {
        providerId: GATEWAY,
        label: "Model gateway",
        note: "Gateway or custom route: may cost money, and Vorteo can't check its usage.",
      },
    ]);
  });

  it("does not hold a thread while a subscription in the order still has room", async () => {
    const verdict = await judgeEndOfOrder(options(settings("ask"), 60), "held");
    expect(verdict).toEqual({ held: false, choices: [] });
  });
});
