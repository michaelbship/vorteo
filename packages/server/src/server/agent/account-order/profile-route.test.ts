import type { AccountOrder } from "@getpaseo/protocol/account-order";
import { describe, expect, test } from "vitest";
import {
  resolveProfileRoute,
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
    route: "subscription",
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

function describeRoute(route: ProfileRoute): string {
  if (route.kind === "run") {
    const skipped = route.passedOver.map(({ model }) => model).join(", ");
    return `run ${route.model} on ${route.account}${route.explicit ? " (explicit choice)" : ""}${
      skipped ? `; passed over ${skipped}` : ""
    }`;
  }
  const why = route.models
    .map(
      ({ model, offered, accounts }) =>
        `${model}: ${offered ? accounts.map((a) => `${a.account} ${a.reason}`).join(", ") : "offered by no account"}`,
    )
    .join("; ");
  return `hold (${route.reason})${why ? ` — ${why}` : ""}`;
}

describe("demo: Planner allows Opus then Sonnet; order is Personal then Endgame", () => {
  const demo = (label: string, route: ProfileRoute) => {
    console.log(`[profile-route demo] ${label}: ${describeRoute(route)}`);
    return route;
  };

  test("Personal has Opus: Opus on Personal", () => {
    const route = demo(
      "Personal has Opus",
      resolve(planner, [
        account("personal", [offer(OPUS, 40), offer(SONNET, 60)]),
        account("endgame", [offer(OPUS, 70), offer(SONNET, 70)]),
      ]),
    );
    expect(route).toMatchObject({ kind: "run", account: "personal", model: OPUS, passedOver: [] });
  });

  test("only Endgame has Opus: Opus on Endgame, not Sonnet on Personal", () => {
    const route = demo(
      "Only Endgame has Opus",
      resolve(planner, [
        account("personal", [offer(OPUS, 0), offer(SONNET, 60)]),
        account("endgame", [offer(OPUS, 70), offer(SONNET, 70)]),
      ]),
    );
    expect(route).toMatchObject({ kind: "run", account: "endgame", model: OPUS });
  });

  test("neither has Opus: Sonnet on Personal", () => {
    const route = demo(
      "Neither has Opus",
      resolve(planner, [
        account("personal", [offer(OPUS, 0), offer(SONNET, 60)]),
        account("endgame", [offer(OPUS, 1), offer(SONNET, 70)]),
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
            { account: "endgame", reason: "low" },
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
        account("endgame", [offer(OPUS, 0), offer(SONNET, 70)]),
      ]),
    );
    expect(route).toMatchObject({ kind: "hold", reason: "no-route", earliestResetAt: at(120) });
  });

  test("a gateway-only model holds without an explicit choice and runs with one", () => {
    const gatewayOnly: ProfileModels = { kind: "single", models: [{ model: "nixy/glm-test" }] };
    const accounts = [
      account("personal", [offer(SONNET, 60)]),
      account("nixy", [offer("nixy/glm-test", null)], { route: "manual" }),
    ];
    const held = demo("Gateway-only model, no explicit choice", resolve(gatewayOnly, accounts));
    expect(held).toMatchObject({
      kind: "hold",
      models: [{ accounts: [{ account: "nixy", reason: "needs-explicit-choice" }] }],
    });
    const chosen = demo(
      "Gateway-only model, owner picked nixy",
      resolve(gatewayOnly, accounts, { explicitAccount: "nixy" }),
    );
    expect(chosen).toMatchObject({ kind: "run", account: "nixy", explicit: true });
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

test("unmeasured and not-ready accounts are passed over", () => {
  const route = resolve(fastWorker, [
    account("cold", [offer(OPUS, 60)], { ready: false }),
    account("unmetered", [offer(OPUS, null)]),
    account("stale", [{ ...offer(OPUS, 60), usage: { fetchedAt: at(-60), windows: [] } }]),
    account("good", [offer(OPUS, 60)]),
  ]);
  expect(route).toMatchObject({
    kind: "run",
    account: "good",
    passedOver: [],
  });
  const none = resolve(fastWorker, [
    account("cold", [offer(OPUS, 60)], { ready: false }),
    account("unmetered", [offer(OPUS, null)]),
  ]);
  expect(none).toMatchObject({
    kind: "hold",
    models: [
      {
        accounts: [
          { account: "cold", reason: "not-ready" },
          { account: "unmetered", reason: "unmeasured" },
        ],
      },
    ],
  });
});

test("a recorded stop makes the model unusable on that account", () => {
  const route = resolve(fastWorker, [
    account("personal", [{ ...offer(OPUS, 50), stop: { resetsAt: at(30) } }]),
    account("endgame", [offer(OPUS, 50)]),
  ]);
  expect(route).toMatchObject({ kind: "run", account: "endgame" });
});

test("an enabled order sets precedence and leaves out unlisted accounts", () => {
  const accounts = [
    account("personal", [offer(OPUS, 50)]),
    account("endgame", [offer(OPUS, 50)]),
    account("spare", [offer(OPUS, 50)]),
  ];
  expect(resolve(fastWorker, accounts, { order: order(["endgame", "personal"]) })).toMatchObject({
    account: "endgame",
  });
  expect(
    resolve(fastWorker, [account("spare", [offer(OPUS, 50)])], { order: order(["personal"]) }),
  ).toMatchObject({ kind: "hold", reason: "unknown-account" });
  expect(resolve(fastWorker, accounts, { order: order(["spare"], false) })).toMatchObject({
    account: "personal",
  });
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
