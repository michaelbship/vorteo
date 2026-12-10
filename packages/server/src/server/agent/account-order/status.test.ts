import { describe, expect, it } from "vitest";
import type { AccountOrder } from "@getpaseo/protocol/account-order";
import { getClaudeManifestModels } from "../providers/claude/model-manifest.js";
import type { AccountOrderTurnOptions } from "./owner-send.js";
import { readAccountOrderStatus } from "./status.js";

const NOW = Date.parse("2026-12-09T20:00:00.000Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const MODEL = getClaudeManifestModels()[0]!.id;
const ref = (n: number) =>
  `installation-account/${String(n).repeat(8)}-1111-4111-8111-111111111111`;

function full(n: number, label: string) {
  return {
    extends: "claude",
    installationAccountId: ref(n).slice("installation-account/".length),
    label,
    env: { VORTEO_CLAUDE_SIGN_IN: "full", CLAUDE_CONFIG_DIR: `/tmp/fixture/${label}` },
  };
}

const settings = {
  providers: {
    "claude-home": full(1, "Home"),
    "claude-endgame": full(2, "Endgame"),
    "claude-spare": full(3, "Spare"),
    "claude-studio": full(4, "Studio"),
    "claude-token": { ...full(5, "Token"), env: { CLAUDE_CONFIG_DIR: "/tmp/fixture/token" } },
    codex: { installationAccountId: ref(6).slice("installation-account/".length), label: "Codex" },
  },
};

function measured(providerId: string, remainingPct: number, resetsAt: string) {
  return {
    providerId,
    displayName: providerId,
    status: "available",
    planLabel: "Max 20x",
    fetchedAt: at(-1),
    windows: [{ id: "weekly", label: "Weekly", remainingPct, resetsAt }],
    details: [{ id: "extra_usage", label: "Extra usage", value: "Disabled" }],
  };
}

const usage = {
  fetchedAt: at(-1),
  providers: [
    measured("claude-home", 34, at(20 * 60)),
    measured("claude-endgame", 80, at(30 * 60)),
    measured("claude-spare", 1, at(10)),
    measured("claude-studio", 62, at(40 * 60)),
  ],
};

function snapshot(provider: string, models: string[]) {
  return { provider, enabled: true, status: "ready", models: models.map((id) => ({ id })) };
}

function thread(id: string, provider: string, leftSpareUntil?: string) {
  return {
    id,
    provider,
    cwd: "/tmp/fixture/workspace",
    lifecycle: "idle",
    runtimeInfo: { model: MODEL },
    config: { model: MODEL },
    profileSwitches: leftSpareUntil
      ? [
          {
            marker: { reason: "auto", from: { provider: "claude-spare" } },
            accountOrderReturnAfter: leftSpareUntil,
          },
        ]
      : [],
  };
}

function options(order: AccountOrder | null): AccountOrderTurnOptions {
  return {
    store: {
      read: async () =>
        order ? { kind: "stored", order, revision: 3 } : { kind: "none", revision: null },
    },
    getSettings: () => settings,
    readUsage: () => usage,
    readProviders: async () => [
      snapshot("claude-home", [MODEL]),
      snapshot("claude-endgame", ["another-model"]),
      snapshot("claude-spare", [MODEL]),
      snapshot("claude-studio", [MODEL]),
      snapshot("claude-token", [MODEL]),
      snapshot("codex", ["gpt"]),
    ],
    switchDependencies: {
      agentManager: {
        listAgents: () => [
          thread("a", "claude-home"),
          thread("b", "claude-home", at(10)),
          { ...thread("c", "claude-studio"), internal: true },
        ],
        isAccountQuotaAllowed: async () => ({ allowed: true }),
      },
    },
    now: () => NOW,
  } as unknown as AccountOrderTurnOptions;
}

const order: AccountOrder = {
  version: 1,
  enabled: true,
  afterLast: "wait",
  rows: [1, 2, 3, 4, 5, 6].map((n) => ({ account: ref(n) })).concat([{ account: "claude-gone" }]),
};

describe("account order status", () => {
  it("judges each row with the move rule's reasons and names now and next", async () => {
    const status = await readAccountOrderStatus(options(order));
    expect(status.enabled).toBe(true);
    expect(status.model).toBe(MODEL);
    expect(
      status.rows.map(({ providerId, movable, eligible, reason }) => [
        providerId,
        movable,
        eligible,
        reason,
      ]),
    ).toEqual([
      ["claude-home", true, true, "room"],
      ["claude-endgame", true, false, "model"],
      ["claude-spare", true, false, "resets-soon"],
      ["claude-studio", true, true, "room"],
      ["claude-token", false, false, "unsupported"],
      ["codex", false, false, "unsupported"],
      ["claude-gone", false, false, "missing"],
    ]);
    expect(status.now).toBe(ref(1));
    // Endgame and Spare come first in the order but the mover skips them.
    expect(status.next).toBe(ref(4));
    const spare = status.rows[2]!;
    expect(spare).toMatchObject({ remainingPct: 1, resetsAt: at(10), heldOff: 1 });
    // Internal threads are not ordinary threads and are not counted.
    expect(status.rows.map(({ threads }) => threads)).toEqual([2, 0, 0, 0, 0, 0, 0]);
  });

  it("judges rows for a requested model and reports an order that is off", async () => {
    const status = await readAccountOrderStatus(options({ ...order, enabled: false }), "other");
    expect(status.enabled).toBe(false);
    expect(status.model).toBe("other");
    expect(status.rows.filter((row) => row.movable).map(({ reason }) => reason)).toEqual([
      "model",
      "model",
      "model",
      "model",
    ]);
    expect(status.now).toBeNull();
    expect(status.next).toBeNull();
  });

  it("describes nothing when no order is stored", async () => {
    expect(await readAccountOrderStatus(options(null))).toMatchObject({
      enabled: false,
      rows: [],
      now: null,
      next: null,
    });
  });
});
