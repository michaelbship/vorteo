import { describe, expect, test } from "vitest";
import {
  paidUsageAllowedByDefault,
  type DaemonPaidUsage,
  type PaidUsageMode,
} from "@getpaseo/protocol/installation-settings";
import type { ProviderUsage } from "@getpaseo/protocol/messages";
import { describeHold } from "../create-agent/profile-route-launch.js";
import { paidModeReadable } from "./paid-usage.js";
import {
  accountVerdict,
  resolveProfileRoute,
  type AccountPayer,
  type OfferedModel,
  type ProfileAccountFacts,
  type ProfileModels,
  type VerdictInput,
} from "./profile-route.js";
import type { Capacity } from "./walk.js";

/**
 * "When a plan runs out" (Settings › Accounts) in profile launches: one row per setting by
 * account kind, for Vorteo's own pick and for the owner's own pick, on a used-up plan.
 */
const NOW = Date.parse("2026-12-11T20:00:00Z");
const RESET = NOW + 60 * 60_000;
const out: Capacity = { kind: "limited", exhausted: true, binding: null, resetAtMs: RESET };
const low: Capacity = { kind: "limited", exhausted: false, binding: null, resetAtMs: RESET };

interface Kind {
  readonly label: string;
  readonly providerType: string;
  readonly payer: AccountPayer;
  readonly reading: ProviderUsage | undefined;
  readonly gateway?: boolean;
}

const reading = (extra: Partial<ProviderUsage>) =>
  ({
    providerId: "x",
    providerLabel: "x",
    status: "available",
    windows: [],
    fetchedAt: new Date(NOW).toISOString(),
    ...extra,
  }) as ProviderUsage;

const KINDS = {
  openaiCredits: {
    label: "OpenAI, credits 12",
    providerType: "codex",
    payer: "plan",
    reading: reading({
      balances: [{ id: "credits", label: "Credits", unit: "credits", remaining: 12 }],
    }),
  },
  openaiNoCredits: {
    label: "OpenAI, credits 0",
    providerType: "codex",
    payer: "plan",
    reading: reading({
      balances: [{ id: "credits", label: "Credits", unit: "credits", remaining: 0 }],
    }),
  },
  claudeExtraOn: {
    label: "Claude, extra usage on",
    providerType: "claude",
    payer: "metered",
    reading: reading({ details: [{ id: "extra_usage", label: "Extra usage", value: "Enabled" }] }),
  },
  claudeExtraOff: {
    label: "Claude Pro, extra usage off",
    providerType: "claude",
    payer: "plan",
    reading: reading({
      planLabel: "Pro",
      details: [{ id: "extra_usage", label: "Extra usage", value: "Disabled" }],
    }),
  },
  gateway: {
    label: "LiteLLM gateway",
    providerType: "codex",
    payer: "pay-per-use",
    reading: undefined,
    gateway: true,
  },
} satisfies Record<string, Kind>;

const SETTINGS: Record<PaidUsageMode, DaemonPaidUsage> = {
  "keep-going": { mode: "keep-going", accounts: {} },
  wait: { mode: "wait", accounts: {} },
  // No per-account choice stored: every account defaults to "pick" (Only if I pick).
  "per-account": { mode: "per-account", accounts: {} },
};

/** The verdict input as profile-facts.ts builds it for one account. */
function input(kind: Kind, mode: PaidUsageMode, pickedByOwner: boolean, capacity = out) {
  const gateway = kind.gateway === true;
  return {
    payer: kind.payer,
    ready: true,
    guaranteed: true,
    capacity,
    pickedByOwner,
    namedByProfile: false,
    noSubscriptionOffers: false,
    pastPlanReadable: !gateway && paidModeReadable(kind.reading, kind.providerType),
    pastPlanByItself: paidUsageAllowedByDefault({
      paidUsage: SETTINGS[mode],
      account: "acct",
      providerType: kind.providerType,
      gateway,
    }),
  } satisfies VerdictInput;
}

const ELIGIBLE = { kind: "eligible" };
const PAST_PLAN = { kind: "last-resort", reason: "past-plan", resetAtMs: RESET };
const skip = (reason: string, resetAtMs: number | null = RESET) => ({
  kind: "skip",
  reason,
  resetAtMs,
});

describe("accountVerdict: a used-up plan, by setting and account kind", () => {
  // [kind, setting, Vorteo's own pick, the owner's own pick]
  const rows: [Kind, PaidUsageMode, unknown, unknown][] = [
    [KINDS.openaiCredits, "keep-going", PAST_PLAN, ELIGIBLE],
    [KINDS.openaiCredits, "wait", skip("credits"), ELIGIBLE],
    [KINDS.openaiCredits, "per-account", skip("credits"), ELIGIBLE],
    [KINDS.openaiNoCredits, "keep-going", skip("out"), skip("out")],
    [KINDS.openaiNoCredits, "wait", skip("out"), skip("out")],
    [KINDS.openaiNoCredits, "per-account", skip("out"), skip("out")],
    [KINDS.claudeExtraOn, "keep-going", PAST_PLAN, ELIGIBLE],
    [KINDS.claudeExtraOn, "wait", skip("extra-usage"), ELIGIBLE],
    [KINDS.claudeExtraOn, "per-account", skip("extra-usage"), ELIGIBLE],
    [KINDS.claudeExtraOff, "keep-going", skip("out"), skip("out")],
    [KINDS.claudeExtraOff, "wait", skip("out"), skip("out")],
    [KINDS.claudeExtraOff, "per-account", skip("out"), skip("out")],
    [KINDS.gateway, "keep-going", skip("pay-per-use", null), skip("out")],
    [KINDS.gateway, "wait", skip("pay-per-use", null), skip("out")],
    [KINDS.gateway, "per-account", skip("pay-per-use", null), skip("out")],
  ];
  for (const [kind, mode, byVorteo, byOwner] of rows)
    test(`${kind.label} under ${mode}`, () => {
      expect(accountVerdict(input(kind, mode, false))).toEqual(byVorteo);
      expect(accountVerdict(input(kind, mode, true))).toEqual(byOwner);
    });

  test("unset default (undefined): OpenAI waits like Claude unless the owner picks it", () => {
    const byVorteo = accountVerdict({
      ...input(KINDS.openaiCredits, "wait", false),
      pastPlanByItself: paidUsageAllowedByDefault({
        paidUsage: undefined,
        account: "acct",
        providerType: "codex",
        gateway: false,
      }),
    });
    expect(byVorteo).toEqual(skip("credits"));
  });

  test("Per account with the owner's choice stored: Use credits lets OpenAI go on", () => {
    const verdict = accountVerdict({
      ...input(KINDS.openaiCredits, "per-account", false),
      pastPlanByItself: paidUsageAllowedByDefault({
        paidUsage: { mode: "per-account", accounts: { acct: "use" } },
        account: "acct",
        providerType: "codex",
        gateway: false,
      }),
    });
    expect(verdict).toEqual(PAST_PLAN);
  });

  test("Per account with the owner's choice stored: Use extra usage lets Claude go on", () => {
    const verdict = accountVerdict({
      ...input(KINDS.claudeExtraOn, "per-account", false),
      pastPlanByItself: paidUsageAllowedByDefault({
        paidUsage: { mode: "per-account", accounts: { acct: "use" } },
        account: "acct",
        providerType: "claude",
        gateway: false,
      }),
    });
    expect(verdict).toEqual(PAST_PLAN);
  });

  test("Per account with OpenAI set to Only if I pick: skipped, and the hold can say credits", () => {
    const verdict = accountVerdict({
      ...input(KINDS.openaiCredits, "per-account", false),
      pastPlanByItself: paidUsageAllowedByDefault({
        paidUsage: { mode: "per-account", accounts: { acct: "pick" } },
        account: "acct",
        providerType: "codex",
        gateway: false,
      }),
    });
    expect(verdict).toEqual(skip("credits"));
  });

  test("a recorded stop wins over credits, whoever picked it", () => {
    for (const picked of [false, true])
      expect(
        accountVerdict({ ...input(KINDS.openaiCredits, "keep-going", picked), stopped: true }),
      ).toEqual(skip("out"));
  });

  test("Claude extra usage on at 1% left: Keep going makes it a last resort, not a skip", () => {
    expect(accountVerdict(input(KINDS.claudeExtraOn, "keep-going", false, low))).toEqual(PAST_PLAN);
    expect(accountVerdict(input(KINDS.claudeExtraOn, "wait", false, low))).toEqual(
      skip("extra-usage"),
    );
  });
});

describe("resolveProfileRoute: free room before paid usage", () => {
  const OPUS = "opus";
  const GPT = "gpt";
  const offer = (model: string, remainingPct: number | null): OfferedModel => ({
    model,
    guaranteed: true,
    usage:
      remainingPct === null
        ? null
        : {
            fetchedAt: new Date(NOW - 60_000).toISOString(),
            windows: [
              {
                id: "weekly",
                label: "Weekly",
                remainingPct,
                resetsAt: new Date(RESET).toISOString(),
              },
            ],
          },
    stop: null,
  });
  const openai = (extra: Partial<ProfileAccountFacts> = {}): ProfileAccountFacts => ({
    ref: "openai",
    providerId: "openai",
    providerType: "codex",
    ready: true,
    payer: "plan",
    models: [offer(GPT, 0)],
    pastPlanReadable: true,
    pastPlanByItself: true,
    ...extra,
  });
  const claude = (remainingPct: number | null, extra: Partial<ProfileAccountFacts> = {}) =>
    ({
      ref: "claude",
      providerId: "claude",
      providerType: "claude",
      ready: true,
      payer: "plan",
      models: [offer(OPUS, remainingPct)],
      ...extra,
    }) satisfies ProfileAccountFacts;
  const profile: ProfileModels = { kind: "multi", models: [{ model: GPT }, { model: OPUS }] };
  const route = (accounts: ProfileAccountFacts[], explicitAccount: string | null = null) =>
    resolveProfileRoute({
      order: {
        version: 1,
        enabled: true,
        rows: accounts.map(({ ref }) => ({ account: ref })),
        afterLast: "ask",
      },
      accounts,
      profile,
      explicitAccount,
      currentProviderType: null,
      nowMs: NOW,
    });

  test("an account with room later in the order runs before credits are spent", () => {
    expect(route([openai(), claude(40)])).toMatchObject({ kind: "run", account: "claude" });
  });

  test("with no free room anywhere, the account allowed past its plan runs", () => {
    expect(route([openai(), claude(0)])).toMatchObject({
      kind: "run",
      account: "openai",
      model: GPT,
    });
  });

  test("a nearly-out plan, which cannot cost money, still goes before paid usage", () => {
    expect(route([openai(), claude(1)])).toMatchObject({ kind: "run", account: "claude" });
  });

  test("paid usage goes before a metered account with unknown usage", () => {
    expect(route([claude(null, { payer: "metered" }), openai()])).toMatchObject({
      kind: "run",
      account: "openai",
    });
  });

  test("the owner's own pick under Wait runs on the credits", () => {
    expect(route([openai({ pastPlanByItself: false })], "openai")).toMatchObject({
      kind: "run",
      account: "openai",
      explicit: true,
    });
  });

  test("under Wait the hold tells the owner he can pick it to use its credits", () => {
    const held = route([openai({ pastPlanByItself: false }), claude(0)]);
    expect(held.kind).toBe("hold");
    if (held.kind !== "hold") return;
    const text = describeHold({ id: "p", name: "Planner" } as never, held, {
      account: (ref) => (ref === "openai" ? "OpenAI 1" : "Claude"),
      nowMs: NOW,
      timeZone: "America/Los_Angeles",
    });
    expect(text).toContain("OpenAI 1 is out of its plan and would use credits");
    expect(text).toContain("Pick OpenAI 1 yourself to use its credits.");
  });
});
