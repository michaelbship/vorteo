import { describe, expect, it } from "vitest";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import type { ProviderOverride } from "@getpaseo/protocol/provider-config";
import { getClaudeManifestModels } from "../providers/claude/model-manifest.js";
import type { StoredAgentRecord } from "../agent-storage.js";
import { hasAccountOrderCandidate, type AccountOrderTurnOptions } from "./owner-send.js";
import { readSharedAccountOrder } from "./shared-order.js";

// The money boundary: with the thread's own account out, the mover picks the next account in the
// order only when it is a Claude web sign-in on Anthropic's address with a measured Pro or Max
// plan and extra usage off. Every other account, however much room it reports, is never chosen.

const NOW = Date.parse("2026-12-10T20:00:00.000Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const MODEL = getClaudeManifestModels()[0]!.id;

/** A Claude account as Settings connects it: no `installationAccountId`. */
function connected(label: string, order: number): ProviderOverride {
  return {
    extends: "claude",
    label,
    order,
    env: { VORTEO_CLAUDE_SIGN_IN: "full", CLAUDE_CONFIG_DIR: `/tmp/fixture/${label}` },
  };
}

interface Destination {
  binding: ProviderOverride;
  planLabel?: string;
  extraUsage?: string;
}

function options(destination: Destination): AccountOrderTurnOptions {
  const config = {
    accountOrderMoves: { enabled: true, afterLast: "wait" },
    providers: {
      "claude-home": connected("Home", 0),
      "claude-next": destination.binding,
    },
  } as unknown as MutableDaemonConfig;
  const reading = (providerId: string, remainingPct: number, plan: Destination) => ({
    providerId,
    displayName: providerId,
    status: "available" as const,
    planLabel: plan.planLabel ?? "Max 20x",
    fetchedAt: at(-1),
    windows: [{ id: "weekly", label: "Weekly", remainingPct, resetsAt: at(20 * 60) }],
    details: [{ id: "extra_usage", label: "Extra usage", value: plan.extraUsage ?? "Disabled" }],
  });
  return {
    store: { read: async () => readSharedAccountOrder(config) },
    getSettings: () => config,
    readUsage: () => ({
      fetchedAt: at(-1),
      providers: [reading("claude-home", 0, destination), reading("claude-next", 90, destination)],
    }),
    readProviders: async () =>
      ["claude-home", "claude-next"].map((provider) => ({
        provider,
        enabled: true,
        status: "ready",
        models: [{ id: MODEL }],
      })),
    switchDependencies: {
      agentManager: { isAccountQuotaAllowed: async () => ({ allowed: true }) },
    },
    now: () => NOW,
  } as unknown as AccountOrderTurnOptions;
}

/** A thread on Home, which is out; its only possible destination is Next. */
const onHome = {
  id: "thread",
  provider: "claude-home",
  cwd: "/tmp/fixture/workspace",
  config: { model: MODEL },
} as unknown as StoredAgentRecord;
const plain = connected("Next", 0.01);

describe("where a thread may move when its account is out", () => {
  it("moves to the next connected Claude account with a measured plan and extra usage off", async () => {
    expect(await hasAccountOrderCandidate(options({ binding: plain }), onHome)).toBe(true);
  });

  it.each<[string, Destination]>([
    [
      "a setup-token sign-in",
      { binding: { ...plain, env: { CLAUDE_CONFIG_DIR: "/tmp/fixture/Next" } } },
    ],
    ["a custom command", { binding: { ...plain, command: ["/opt/fixture/claude"] } }],
    [
      "an address other than Anthropic's",
      {
        binding: {
          ...plain,
          env: { ...plain.env, ANTHROPIC_BASE_URL: "https://proxy.example.test" },
        },
      },
    ],
    ["extra usage on", { binding: plain, extraUsage: "Enabled" }],
    ["a plan other than Pro or Max", { binding: plain, planLabel: "Team" }],
  ])("never moves to %s", async (_name, destination) => {
    expect(await hasAccountOrderCandidate(options(destination), onHome)).toBe(false);
  });
});
