import type { AccountOrder } from "@getpaseo/protocol/account-order";
import { describe, expect, test } from "vitest";
import { withProfileModels } from "@getpaseo/protocol/agent-profile";
import type { Capacity } from "./walk.js";
import {
  accountVerdict,
  resolveProfileRoute,
  resolveSavedProfileRoute,
  type VerdictInput,
  type OfferedModel,
  type ProfileAccountFacts,
  type ProfileModels,
  type ProfileRoute,
} from "./profile-route.js";

const NOW = Date.parse("2026-12-09T18:00:00Z");
const OPUS = "claude-opus-test";
const SONNET = "claude-sonnet-test";
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

function offer(model: string, remainingPct: number | null, extra: Partial<OfferedModel> = {}) {
  return {
    model,
    guaranteed: true,
    usage:
      remainingPct === null
        ? null
        : {
            fetchedAt: at(-1),
            windows: [{ id: "weekly", label: "Weekly", remainingPct, resetsAt: at(120) }],
          },
    stop: null,
    ...extra,
  } satisfies OfferedModel;
}

function account(
  ref: string,
  models: readonly OfferedModel[],
  extra: Partial<ProfileAccountFacts> = {},
): ProfileAccountFacts {
  return {
    ref,
    providerId: ref,
    providerType: "claude",
    ready: true,
    payer: "plan",
    models,
    ...extra,
  };
}

function order(refs: readonly string[], enabled = true): AccountOrder {
  return { version: 1, enabled, rows: refs.map((ref) => ({ account: ref })), afterLast: "ask" };
}

const planner: ProfileModels = { kind: "multi", models: [{ model: OPUS }, { model: SONNET }] };
const fastWorker: ProfileModels = { kind: "single", models: [{ model: OPUS }] };

function resolve(
  profile: ProfileModels,
  accounts: readonly ProfileAccountFacts[],
  options: { explicitAccount?: string; current?: string; order?: AccountOrder | null } = {},
): ProfileRoute {
  return resolveProfileRoute({
    order: options.order === undefined ? order(accounts.map(({ ref }) => ref)) : options.order,
    accounts,
    profile,
    explicitAccount: options.explicitAccount ?? null,
    currentProviderType: options.current ?? null,
    nowMs: NOW,
  });
}

describe("demo: Planner allows Opus then Sonnet; order is Personal then Spare", () => {
  const demo = (_label: string, route: ProfileRoute) => route;

  test("Personal has Opus: Opus on Personal", () => {
    const route = demo(
      "Personal has Opus",
      resolve(planner, [
        account("personal", [offer(OPUS, 40), offer(SONNET, 60)]),
        account("spare", [offer(OPUS, 70), offer(SONNET, 70)]),
      ]),
    );
    expect(route).toMatchObject({ kind: "run", account: "personal", model: OPUS, passedOver: [] });
  });

  test("only Spare has Opus: Opus on Spare, not Sonnet on Personal", () => {
    const route = demo(
      "Only Spare has Opus",
      resolve(planner, [
        account("personal", [offer(OPUS, 0), offer(SONNET, 60)]),
        account("spare", [offer(OPUS, 70), offer(SONNET, 70)]),
      ]),
    );
    expect(route).toMatchObject({ kind: "run", account: "spare", model: OPUS });
  });

  test("neither has Opus: Sonnet on Personal", () => {
    const route = demo(
      "Neither has Opus",
      resolve(planner, [
        account("personal", [offer(OPUS, 0), offer(SONNET, 60)]),
        account("spare", [offer(OPUS, 1), offer(SONNET, 70)]),
      ]),
    );
    expect(route).toMatchObject({
      kind: "run",
      account: "personal",
      model: SONNET,
      passedOver: [
        {
          model: OPUS,
          offered: true,
          accounts: [
            { account: "personal", reason: "out" },
            { account: "spare", reason: "low" },
          ],
        },
      ],
    });
  });

  test("an exact single-model profile holds instead of falling back", () => {
    const route = demo(
      "Fast worker (Opus only), no Opus anywhere",
      resolve(fastWorker, [
        account("personal", [offer(OPUS, 0), offer(SONNET, 60)]),
        account("spare", [offer(OPUS, 0), offer(SONNET, 70)]),
      ]),
    );
    expect(route).toMatchObject({ kind: "hold", reason: "no-route", earliestResetAt: at(120) });
  });

  test("a gateway is skipped while a subscription offers the model, and runs when picked", () => {
    const gatewayModel: ProfileModels = { kind: "single", models: [{ model: "studio/glm-test" }] };
    const accounts = [
      account("personal", [offer("studio/glm-test", 0)]),
      account("studio", [offer("studio/glm-test", null)], { payer: "pay-per-use" }),
    ];
    const held = demo("Gateway model, a subscription offers it", resolve(gatewayModel, accounts));
    expect(held).toMatchObject({
      kind: "hold",
      models: [
        {
          accounts: [
            { account: "personal", reason: "out" },
            { account: "studio", reason: "pay-per-use" },
          ],
        },
      ],
    });
    const chosen = demo(
      "Gateway model, owner picked studio",
      resolve(gatewayModel, accounts, { explicitAccount: "studio" }),
    );
    expect(chosen).toMatchObject({ kind: "run", account: "studio", explicit: true });
  });

  test("literal rule: a gateway-only model holds while a subscription of the type is configured", () => {
    // The owner's rule (11 December): a paid gateway runs only by an explicit choice; the
    // subscription lacking the model is not one.
    const gatewayOnly: ProfileModels = { kind: "single", models: [{ model: "studio/glm-test" }] };
    const accounts = [
      account("personal", [offer(SONNET, 60)]),
      account("studio", [offer("studio/glm-test", null)], { payer: "pay-per-use" }),
    ];
    expect(resolve(gatewayOnly, accounts)).toMatchObject({
      kind: "hold",
      models: [
        {
          model: "studio/glm-test",
          offered: true,
          accounts: [
            { account: "personal", reason: "not-offered" },
            { account: "studio", reason: "pay-per-use" },
          ],
        },
      ],
    });
  });

  test("with no subscription of the type configured, a gateway-only model runs on the gateway", () => {
    const gatewayOnly: ProfileModels = { kind: "single", models: [{ model: "studio/glm-test" }] };
    const accounts = [
      account("studio", [offer("studio/glm-test", null)], { payer: "pay-per-use" }),
    ];
    expect(resolve(gatewayOnly, accounts)).toMatchObject({ kind: "run", account: "studio" });
  });
});

test("skips a model no account offers", () => {
  const profile: ProfileModels = {
    kind: "multi",
    models: [{ model: "absent-model" }, { model: SONNET }],
  };
  const route = resolve(profile, [account("personal", [offer(SONNET, 50)])]);
  expect(route).toMatchObject({
    kind: "run",
    model: SONNET,
    passedOver: [{ model: "absent-model", offered: false, accounts: [] }],
  });
});

test("a single profile uses only its first model", () => {
  const route = resolve({ kind: "single", models: [{ model: OPUS }, { model: SONNET }] }, [
    account("personal", [offer(OPUS, 0), offer(SONNET, 60)]),
  ]);
  expect(route).toMatchObject({ kind: "hold", models: [{ model: OPUS }] });
});

test("an alias that may substitute is never chosen automatically", () => {
  const route = resolve(fastWorker, [account("gateway", [offer(OPUS, 60, { guaranteed: false })])]);
  expect(route).toMatchObject({
    kind: "hold",
    models: [{ accounts: [{ account: "gateway", reason: "may-substitute" }] }],
  });
  const chosen = resolve(
    fastWorker,
    [account("gateway", [offer(OPUS, 60, { guaranteed: false })])],
    {
      explicitAccount: "gateway",
    },
  );
  expect(chosen).toMatchObject({ kind: "run", modelGuaranteed: false });
});

test("a gateway that guarantees the model and is metered runs automatically", () => {
  const route = resolve(fastWorker, [account("gateway", [offer(OPUS, 60)])]);
  expect(route).toMatchObject({ kind: "run", account: "gateway", modelGuaranteed: true });
});

test("not-ready accounts are passed over; unmeasured and stale ones are eligible", () => {
  // KNOWN-LIMITATION(profile-route-unknown-usage-eligible) in profile-route.ts.
  const route = resolve(fastWorker, [
    account("cold", [offer(OPUS, 60)], { ready: false }),
    account("unmetered", [offer(OPUS, null)]),
    account("good", [offer(OPUS, 60)]),
  ]);
  expect(route).toMatchObject({ kind: "run", account: "unmetered", passedOver: [] });
  const stale = resolve(fastWorker, [
    account("cold", [offer(OPUS, 60)], { ready: false }),
    account("stale", [{ ...offer(OPUS, 0), usage: { fetchedAt: at(-60), windows: [] } }]),
  ]);
  expect(stale).toMatchObject({ kind: "run", account: "stale" });
  const none = resolve(fastWorker, [account("cold", [offer(OPUS, 60)], { ready: false })]);
  expect(none).toMatchObject({
    kind: "hold",
    models: [{ accounts: [{ account: "cold", reason: "not-ready" }] }],
  });
});

test("an account only nearly out is a last resort after every model of the profile", () => {
  const route = resolve(planner, [
    account("personal", [offer(OPUS, 1), offer(SONNET, 0)]),
    account("spare", [offer(OPUS, 0), offer(SONNET, 0)]),
  ]);
  expect(route).toMatchObject({ kind: "run", account: "personal", model: OPUS });
});

test("a recorded stop makes the model unusable on that account", () => {
  const route = resolve(fastWorker, [
    account("personal", [{ ...offer(OPUS, 50), stop: { resetsAt: at(30) } }]),
    account("spare", [offer(OPUS, 50)]),
  ]);
  expect(route).toMatchObject({ kind: "run", account: "spare" });
});

test("the order sets precedence and leaves out unlisted accounts", () => {
  const accounts = [
    account("personal", [offer(OPUS, 50)]),
    account("spare", [offer(OPUS, 50)]),
    account("spare", [offer(OPUS, 50)]),
  ];
  expect(resolve(fastWorker, accounts, { order: order(["spare", "personal"]) })).toMatchObject({
    account: "spare",
  });
  expect(
    resolve(fastWorker, [account("spare", [offer(OPUS, 50)])], { order: order(["personal"]) }),
  ).toMatchObject({ kind: "hold", reason: "unknown-account" });
});

test("with moves off the order's rows still set precedence for a new thread", () => {
  // "Move in order" governs only automatic moves of running threads, never routing.
  const accounts = [
    account("personal", [offer(OPUS, 50)]),
    account("spare", [offer(OPUS, 50)]),
    account("spare", [offer(OPUS, 50)]),
  ];
  expect(
    resolve(fastWorker, accounts, { order: order(["spare", "spare", "personal"], false) }),
  ).toMatchObject({ kind: "run", account: "spare" });
  expect(
    resolve(fastWorker, [account("spare", [offer(OPUS, 50)])], {
      order: order(["personal"], false),
    }),
  ).toMatchObject({ kind: "hold", reason: "unknown-account" });
});

test("reports a provider crossing for an existing thread", () => {
  const accounts = [account("codex", [offer(SONNET, 50)], { providerType: "codex" })];
  expect(resolve(planner, accounts, { current: "claude" })).toMatchObject({
    kind: "run",
    crossesProvider: true,
  });
  expect(resolve(planner, accounts, { current: "codex" })).toMatchObject({
    crossesProvider: false,
  });
  expect(resolve(planner, accounts)).toMatchObject({ crossesProvider: false });
});

test("an explicit choice still holds on an exhausted or unknown account", () => {
  const accounts = [account("personal", [offer(OPUS, 0)])];
  expect(resolve(fastWorker, accounts, { explicitAccount: "personal" })).toMatchObject({
    kind: "hold",
    models: [{ accounts: [{ reason: "out" }] }],
  });
  expect(resolve(fastWorker, accounts, { explicitAccount: "missing" })).toMatchObject({
    kind: "hold",
    reason: "unknown-account",
  });
});

test("a profile with no models holds", () => {
  expect(resolve({ kind: "multi", models: [] }, [account("personal", [])])).toMatchObject({
    kind: "hold",
    reason: "no-models",
  });
});

describe("accountVerdict: one account, one model (the coordinator's rule, 10 December)", () => {
  const room: Capacity = { kind: "room" };
  const unknown: Capacity = { kind: "unmeasured" };
  const out: Capacity = {
    kind: "limited",
    exhausted: true,
    binding: null,
    resetAtMs: NOW + 60_000,
  };
  const low: Capacity = {
    kind: "limited",
    exhausted: false,
    binding: null,
    resetAtMs: NOW + 60_000,
  };
  const base: VerdictInput = {
    payer: "plan",
    ready: true,
    guaranteed: true,
    capacity: room,
    pickedByOwner: false,
    namedByProfile: false,
    noSubscriptionOffers: false,
  };
  const ELIGIBLE = { kind: "eligible" };
  const skip = (reason: string, resetAtMs: number | null = null) => ({
    kind: "skip",
    reason,
    resetAtMs,
  });
  const rows: [string, Partial<VerdictInput>, unknown][] = [
    ["not ready: skipped", { ready: false }, skip("not-ready")],
    [
      "known stop or exhausted: skipped with its reason",
      { capacity: out },
      skip("out", NOW + 60_000),
    ],
    [
      "known stop on the account the owner picked: still skipped",
      { capacity: out, pickedByOwner: true },
      skip("out", NOW + 60_000),
    ],
    ["known room: eligible", { capacity: room }, ELIGIBLE],
    ["unknown (no, stale or no readings at all): eligible", { capacity: unknown }, ELIGIBLE],
    [
      "nearly out (1% rule), extra usage off: only a last resort",
      { capacity: low },
      { kind: "last-resort", reason: "low", resetAtMs: NOW + 60_000 },
    ],
    [
      "nearly out, metered, not picked: skipped, it would cost money",
      { payer: "metered", capacity: low },
      skip("extra-usage", NOW + 60_000),
    ],
    [
      "nearly out, metered, owner picked it: eligible",
      { payer: "metered", capacity: low, pickedByOwner: true },
      ELIGIBLE,
    ],
    [
      "nearly out, metered, named by the profile entry: eligible",
      { payer: "metered", capacity: low, namedByProfile: true },
      ELIGIBLE,
    ],
    ["extra usage on, plan has room: eligible", { payer: "metered", capacity: room }, ELIGIBLE],
    [
      "R-S1: metered (extra usage on, setup-token, API key), usage unknown: only a last resort",
      { payer: "metered", capacity: unknown },
      { kind: "last-resort", reason: "metered-unknown", resetAtMs: null },
    ],
    [
      "R-S1: metered, usage unknown, picked by the owner: eligible",
      { payer: "metered", capacity: unknown, pickedByOwner: true },
      ELIGIBLE,
    ],
    [
      "R-S1: metered, usage unknown, named by the profile: eligible",
      { payer: "metered", capacity: unknown, namedByProfile: true },
      ELIGIBLE,
    ],
    [
      "extra usage on, plan out: skipped, it would cost money",
      { payer: "metered", capacity: out },
      skip("extra-usage", NOW + 60_000),
    ],
    [
      "extra usage on, plan out, owner picked it: eligible",
      { payer: "metered", capacity: out, pickedByOwner: true },
      ELIGIBLE,
    ],
    [
      "pay-per-use, not named, a subscription offers the model: skipped",
      { payer: "pay-per-use", guaranteed: false },
      skip("pay-per-use"),
    ],
    [
      "pay-per-use named by the profile entry: eligible",
      { payer: "pay-per-use", namedByProfile: true },
      ELIGIBLE,
    ],
    [
      "pay-per-use the owner picked: eligible",
      { payer: "pay-per-use", pickedByOwner: true, guaranteed: false },
      ELIGIBLE,
    ],
    [
      "pay-per-use, no subscription on this Host offers the model: eligible, as today",
      { payer: "pay-per-use", guaranteed: false, noSubscriptionOffers: true },
      ELIGIBLE,
    ],
    [
      "pay-per-use named but out: skipped",
      { payer: "pay-per-use", namedByProfile: true, capacity: out },
      skip("out", NOW + 60_000),
    ],
    [
      "alias that may serve another model, not chosen: skipped",
      { guaranteed: false },
      skip("may-substitute"),
    ],
    [
      "Codex under quota-gate with no measured windows: eligible",
      { payer: "plan", capacity: unknown },
      ELIGIBLE,
    ],
    [
      "Codex under pinned-only or no-credits, not named: skipped",
      { payer: "named-only" },
      skip("needs-explicit-choice"),
    ],
    [
      "Codex under pinned-only, no subscription offers the model: still skipped",
      { payer: "named-only", noSubscriptionOffers: true },
      skip("needs-explicit-choice"),
    ],
    [
      "Codex under pinned-only, named by the profile: eligible",
      { payer: "named-only", namedByProfile: true },
      ELIGIBLE,
    ],
    [
      "pay-per-use, a subscription of the type configured, nobody chose it: skipped",
      { payer: "pay-per-use" },
      skip("pay-per-use"),
    ],
    [
      "excluded by the launch's project: skipped, whatever else is true",
      { excludedByProject: true, pickedByOwner: true, capacity: room },
      skip("excluded"),
    ],
  ];
  test.each(rows)("%s", (_label, input, expected) => {
    expect(accountVerdict({ ...base, ...input })).toEqual(expected);
  });
});

describe("R-S1: a metered account with unknown usage is only a last resort", () => {
  const meteredUnknown = (ref: string) => account(ref, [offer(OPUS, null)], { payer: "metered" });
  test("an account with known room later in the order runs first", () => {
    const route = resolve(
      fastWorker,
      [meteredUnknown("work"), account("home", [offer(OPUS, 60)])],
      {
        order: order(["work", "home"]),
      },
    );
    expect(route).toMatchObject({ kind: "run", account: "home" });
  });
  test("with no other account that can run, it still runs", () => {
    const route = resolve(fastWorker, [meteredUnknown("work")], { order: order(["work"]) });
    expect(route).toMatchObject({ kind: "run", account: "work" });
  });
  test("a nearly-out plan, which cannot cost money, goes before it", () => {
    const route = resolve(
      fastWorker,
      [meteredUnknown("work"), account("home", [offer(OPUS, 0.5)])],
      {
        order: order(["work", "home"]),
      },
    );
    expect(route).toMatchObject({ kind: "run", account: "home" });
  });
  test("a later model with known room runs before it", () => {
    const route = resolve(planner, [meteredUnknown("work"), account("home", [offer(SONNET, 60)])], {
      order: order(["work", "home"]),
    });
    expect(route).toMatchObject({ kind: "run", account: "home", model: SONNET });
  });
});

describe("SEC-1: gateway pinning is scoped per choice, never across a multi-model profile", () => {
  const GPT = "gpt-5.4";
  const CHEAP = "studio/cheap-fallback";

  test("pinning a gateway on a later fallback model never authorizes it for an earlier Claude entry", () => {
    const profile: ProfileModels = {
      kind: "multi",
      models: [
        { provider: "claude", model: OPUS },
        { provider: "codex", model: GPT },
        { provider: "gateway-account-1", model: CHEAP },
      ],
    };
    const claudeOut = account("claude-work", [offer(OPUS, 0)], { providerType: "claude" });
    const codexReady = account("codex-work", [offer(GPT, 80)], { providerType: "codex" });
    const gateway = account(
      "gateway-account-1",
      [offer(OPUS, 100, { guaranteed: false }), offer(CHEAP, 100, { guaranteed: false })],
      { providerType: "claude", payer: "pay-per-use", pinnedByProfile: true },
    );
    const route = resolve(profile, [claudeOut, codexReady, gateway], {
      order: order(["claude-work", "gateway-account-1", "codex-work"]),
    });
    expect(route).toMatchObject({
      kind: "run",
      providerId: "codex-work",
      model: GPT,
      choiceProvider: "codex",
    });
  });

  test("same-model subscription entry falls back to Codex before a later gateway-pinned entry for the same model", () => {
    const profile: ProfileModels = {
      kind: "multi",
      models: [
        { provider: "claude", model: OPUS },
        { provider: "codex", model: GPT },
        { provider: "gateway-account-1", model: OPUS },
      ],
    };
    const claudeOut = account("claude-work", [offer(OPUS, 0)], { providerType: "claude" });
    const codexReady = account("codex-work", [offer(GPT, 80)], { providerType: "codex" });
    const gateway = account("gateway-account-1", [offer(OPUS, 100, { guaranteed: false })], {
      providerType: "claude",
      payer: "pay-per-use",
      pinnedByProfile: true,
    });
    expect(
      resolve(profile, [claudeOut, codexReady, gateway], {
        order: order(["claude-work", "gateway-account-1", "codex-work"]),
      }),
    ).toMatchObject({
      kind: "run",
      providerId: "codex-work",
      model: GPT,
      choiceProvider: "codex",
    });

    // Once Codex is also out, the explicit gateway-pinned Entry 2 runs with modelGuaranteed: true.
    const codexOut = account("codex-work", [offer(GPT, 0)], { providerType: "codex" });
    expect(
      resolve(profile, [claudeOut, codexOut, gateway], {
        order: order(["claude-work", "gateway-account-1", "codex-work"]),
      }),
    ).toMatchObject({
      kind: "run",
      providerId: "gateway-account-1",
      model: OPUS,
      choiceProvider: "gateway-account-1",
      modelGuaranteed: true,
    });
  });

  test("family-level Claude choice never pins built-in claude at 1% remaining (extra-usage protection)", () => {
    const profile: ProfileModels = {
      kind: "multi",
      models: [{ provider: "claude", model: OPUS }],
    };
    for (const pinnedByProfile of [false, undefined] as const) {
      const builtInLow = account("claude", [offer(OPUS, 1)], {
        providerType: "claude",
        payer: "metered",
        ...(pinnedByProfile !== undefined ? { pinnedByProfile } : {}),
      });
      const subscriptionReady = account("claude-work", [offer(OPUS, 80)], {
        providerType: "claude",
        payer: "plan",
      });
      const route = resolve(profile, [builtInLow, subscriptionReady], {
        order: order(["claude", "claude-work"]),
      });
      expect(route).toMatchObject({
        kind: "run",
        providerId: "claude-work",
        model: OPUS,
      });

      // When built-in claude is the only account at 1% left with extra usage on, it holds rather
      // than billing extra usage.
      const held = resolve(profile, [builtInLow], { order: order(["claude"]) });
      expect(held).toMatchObject({
        kind: "hold",
        models: [{ model: OPUS, accounts: [{ account: "claude", reason: "extra-usage" }] }],
      });
    }
  });

  test("family-level Claude choice treats built-in claude with unknown usage as metered-unknown last resort", () => {
    const profile: ProfileModels = {
      kind: "multi",
      models: [{ provider: "claude", model: OPUS }],
    };
    const builtInUnknown = account("claude", [{ model: OPUS, guaranteed: true, usage: null }], {
      providerType: "claude",
      payer: "metered",
      pinnedByProfile: false,
    });
    const subscriptionReady = account("claude-work", [offer(OPUS, 80)], {
      providerType: "claude",
      payer: "plan",
    });
    const route = resolve(profile, [builtInUnknown, subscriptionReady], {
      order: order(["claude", "claude-work"]),
    });
    expect(route).toMatchObject({
      kind: "run",
      providerId: "claude-work",
      model: OPUS,
    });
  });

  test("family-level Codex choice never pins built-in codex under named-only protection", () => {
    const profile: ProfileModels = {
      kind: "multi",
      models: [{ provider: "codex", model: GPT }],
    };
    const builtInCodex = account("codex", [offer(GPT, 90)], {
      providerType: "codex",
      payer: "named-only",
    });
    const codexWork = account("codex-work", [offer(GPT, 80)], {
      providerType: "codex",
      payer: "plan",
    });
    const route = resolve(profile, [builtInCodex, codexWork], {
      order: order(["codex", "codex-work"]),
    });
    expect(route).toMatchObject({
      kind: "run",
      providerId: "codex-work",
      model: GPT,
    });
  });
});

describe("a model line that cannot run at the profile's permission level ", () => {
  test("is passed over like a model no account offers", () => {
    const profile = withProfileModels(
      { id: "role", name: "Reviewer", provider: "omp", permissionLevel: "read-only" },
      [
        { provider: "omp", model: OPUS, modeId: "full" },
        { provider: "claude", model: SONNET, modeId: "bypassPermissions" },
      ],
    );
    const route = resolveSavedProfileRoute(profile, {
      order: order(["omp-account", "personal"]),
      accounts: [
        account("omp-account", [offer(OPUS, 80)], { providerId: "omp", providerType: "omp" }),
        account("personal", [offer(SONNET, 60)]),
      ],
      explicitAccount: null,
      currentProviderType: null,
      nowMs: NOW,
    });
    expect(route).toMatchObject({ kind: "run", account: "personal", model: SONNET });
  });
});

describe("a line names an exact account only when naming it is the consent to spend", () => {
  const line = (provider: string): ProfileModels => ({
    kind: "single",
    models: [{ model: OPUS, provider }],
  });

  test.each(["plan", "metered"] as const)(
    "A4: a line naming a %s account follows the owner's order for its type",
    (payer) => {
      const route = resolve(line("spare"), [
        account("personal", [offer(OPUS, 40)]),
        account("spare", [offer(OPUS, 70)], { payer }),
      ]);
      expect(route).toMatchObject({
        kind: "run",
        account: "personal",
        model: OPUS,
        choiceProvider: "spare",
      });
    },
  );

  test.each(["pay-per-use", "named-only"] as const)(
    "A2, A3: a line naming a %s account runs only there",
    (payer) => {
      const route = resolve(line("gateway"), [
        account("personal", [offer(OPUS, 40)]),
        account("gateway", [offer(OPUS, null)], { payer, pinnedByProfile: true }),
      ]);
      expect(route).toMatchObject({ kind: "run", account: "gateway", model: OPUS });
    },
  );

  test("A5: a line naming an account that no longer exists is served by no account", () => {
    const route = resolve(line("gone"), [account("personal", [offer(OPUS, 40)])]);
    expect(route.kind).toBe("hold");
  });
});
