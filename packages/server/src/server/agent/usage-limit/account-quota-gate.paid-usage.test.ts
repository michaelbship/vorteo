import { describe, expect, it } from "vitest";
import type { DaemonPaidUsage } from "@getpaseo/protocol/installation-settings";
import type { ProviderUsage } from "@getpaseo/protocol/messages";
import { mayGoPastPlan } from "../account-order/paid-usage.js";
import { AccountQuotaGate } from "./account-quota-gate.js";

/**
 * The launch quota gate (queued turns, schedules, wakes, reviews) with "When a plan runs out":
 * a used-up plan window no longer blocks an account that may go past its plan and whose paid
 * usage is readable now. Live stops and held threads still block.
 */
const T0 = Date.parse("2026-12-11T20:00:00.000Z");
const RESET = new Date(T0 + 3 * 24 * 60 * 60_000).toISOString();
const PER_ACCOUNT: DaemonPaidUsage = { mode: "per-account", accounts: {} };

function exhausted(
  providerId: string,
  extra: Partial<Pick<ProviderUsage, "balances" | "details">>,
): ProviderUsage {
  return {
    providerId,
    providerLabel: providerId,
    status: "available",
    fetchedAt: new Date(T0).toISOString(),
    windows: [{ id: "weekly", label: "Weekly", usedPct: 100, remainingPct: 0, resetsAt: RESET }],
    ...extra,
  } as ProviderUsage;
}

const credits = (remaining: number) => ({
  balances: [{ id: "credits", label: "Credits", unit: "credits", remaining }],
});
const extraUsage = (value: "Enabled" | "Disabled") => ({
  details: [{ id: "extra_usage", label: "Extra usage", value }],
});

function gate(input: {
  usage: ProviderUsage;
  providerType: string;
  paidUsage?: DaemonPaidUsage;
  gateway?: boolean;
}) {
  return new AccountQuotaGate({
    readCachedUsage: async () => ({
      fetchedAt: new Date(T0).toISOString(),
      providers: [input.usage],
    }),
    readHeldThreads: async () => [],
    resolveProviderType: () => input.providerType,
    now: () => T0,
    mayGoPastPlan: ({ provider, providerType, usage, ownerPicked }) =>
      mayGoPastPlan({
        paidUsage: input.paidUsage,
        providerId: provider,
        providerType,
        gateway: input.gateway === true,
        reading: usage,
        ownerPicked,
      }),
  });
}

const BLOCKED = { allowed: false, source: "usage_telemetry", resetsAt: RESET };
const ALLOWED = { allowed: true };

describe("launch quota gate: paid usage past the plan", () => {
  it.each([
    [
      "OpenAI, credits above 0, plan used up, Per account without explicit choice: blocked",
      { usage: exhausted("codex", credits(12)), providerType: "codex", paidUsage: PER_ACCOUNT },
      BLOCKED,
    ],
    [
      "OpenAI, no setting stored yet (unset default Wait): blocked",
      { usage: exhausted("codex", credits(12)), providerType: "codex" },
      BLOCKED,
    ],
    [
      "OpenAI, credits above 0, Per account on Use credits: allowed",
      {
        usage: exhausted("codex", credits(12)),
        providerType: "codex",
        paidUsage: { mode: "per-account", accounts: { codex: "use" } },
      },
      ALLOWED,
    ],
    [
      "OpenAI, credits above 0, Keep going: allowed",
      {
        usage: exhausted("codex", credits(12)),
        providerType: "codex",
        paidUsage: { mode: "keep-going", accounts: {} },
      },
      ALLOWED,
    ],
    [
      "OpenAI, credits at 0: blocked as today",
      { usage: exhausted("codex", credits(0)), providerType: "codex", paidUsage: PER_ACCOUNT },
      BLOCKED,
    ],
    [
      "OpenAI, no credits balance read: blocked as today",
      { usage: exhausted("codex", {}), providerType: "codex", paidUsage: PER_ACCOUNT },
      BLOCKED,
    ],
    [
      "OpenAI, credits above 0, Wait: blocked",
      {
        usage: exhausted("codex", credits(12)),
        providerType: "codex",
        paidUsage: { mode: "wait", accounts: {} },
      },
      BLOCKED,
    ],
    [
      "OpenAI, credits above 0, Per account on Only if I pick: blocked",
      {
        usage: exhausted("codex", credits(12)),
        providerType: "codex",
        paidUsage: { mode: "per-account", accounts: { codex: "pick" } },
      },
      BLOCKED,
    ],
    [
      "Claude, extra usage on, default (Only if I pick): blocked as today",
      {
        usage: exhausted("claude", extraUsage("Enabled")),
        providerType: "claude",
        paidUsage: PER_ACCOUNT,
      },
      BLOCKED,
    ],
    [
      "Claude, extra usage on, Per account on Use extra usage: allowed",
      {
        usage: exhausted("claude", extraUsage("Enabled")),
        providerType: "claude",
        paidUsage: { mode: "per-account", accounts: { claude: "use" } },
      },
      ALLOWED,
    ],
    [
      "Claude, extra usage on, Keep going: allowed",
      {
        usage: exhausted("claude", extraUsage("Enabled")),
        providerType: "claude",
        paidUsage: { mode: "keep-going", accounts: {} },
      },
      ALLOWED,
    ],
    [
      "Claude, extra usage off, Keep going: blocked (nothing to go on)",
      {
        usage: exhausted("claude", extraUsage("Disabled")),
        providerType: "claude",
        paidUsage: { mode: "keep-going", accounts: {} },
      },
      BLOCKED,
    ],
    [
      "a gateway never takes part, even under Keep going",
      {
        usage: exhausted("gateway-account-1", credits(50)),
        providerType: "codex",
        paidUsage: { mode: "keep-going", accounts: {} },
        gateway: true,
      },
      BLOCKED,
    ],
  ])("%s", async (_label, input, expected) => {
    expect(await gate(input).check(input.usage.providerId)).toEqual(expected);
  });

  it("the owner's own pick may go past the plan under Wait, only while credits are above 0", async () => {
    const wait: DaemonPaidUsage = { mode: "wait", accounts: {} };
    expect(
      await gate({
        usage: exhausted("codex", credits(12)),
        providerType: "codex",
        paidUsage: wait,
      }).check("codex", null, { ownerPicked: true }),
    ).toEqual(ALLOWED);
    expect(
      await gate({
        usage: exhausted("codex", credits(0)),
        providerType: "codex",
        paidUsage: wait,
      }).check("codex", null, { ownerPicked: true }),
    ).toEqual(BLOCKED);
  });

  it("a live stop still blocks an account with credits (the provider itself refused)", async () => {
    const g = gate({
      usage: exhausted("codex", credits(12)),
      providerType: "codex",
      paidUsage: { mode: "keep-going", accounts: {} },
    });
    g.recordLiveStop("codex", { usageLimit: { resetsAt: RESET } });
    expect(await g.check("codex")).toEqual({
      allowed: false,
      source: "live_stop",
      resetsAt: RESET,
    });
  });

  it("a held thread still blocks an account with credits", async () => {
    const g = new AccountQuotaGate({
      readCachedUsage: async () => ({
        fetchedAt: new Date(T0).toISOString(),
        providers: [exhausted("codex", credits(12))],
      }),
      readHeldThreads: async () => [
        { hold: { stoppedAt: new Date(T0 - 60_000).toISOString(), resetsAt: RESET, attempts: 0 } },
      ],
      resolveProviderType: () => "codex",
      now: () => T0,
      mayGoPastPlan: () => true,
    });
    expect(await g.check("codex")).toEqual({
      allowed: false,
      source: "usage_hold",
      resetsAt: RESET,
    });
  });

  it("a waiting thread the owner picked wakes on recheck while its credits last", async () => {
    const woken: string[] = [];
    const g = new AccountQuotaGate({
      readCachedUsage: async () => ({
        fetchedAt: new Date(T0).toISOString(),
        providers: [exhausted("codex", credits(12))],
      }),
      readHeldThreads: async () => [],
      resolveProviderType: () => "codex",
      now: () => T0,
      onQueueWake: (id) => woken.push(id),
      mayGoPastPlan: ({ ownerPicked }) => ownerPicked,
    });
    g.registerWaitingAgent("owner-thread", "codex", null, RESET, { ownerPicked: true });
    g.registerWaitingAgent("vorteo-thread", "codex", null, RESET);
    await g.recheckWaitingAgents();
    expect(woken).toEqual(["owner-thread"]);
  });
});
