import { describe, expect, it } from "vitest";
import { withProfileModels, type ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import type { AgentSessionConfig } from "../agent-sdk-types.js";
import { readProfileRouteFacts, type OtherPayerPolicy } from "../account-order/profile-facts.js";
import type { AccountOrderTurnOptions } from "../account-order/owner-send.js";
import {
  ProfileRouteHoldError,
  describeHold,
  routeNewThreadProfile,
} from "./profile-route-launch.js";
import { ProfileLaunchError } from "./profile.js";

// Demo for step 5c: a NEW thread on a two-model profile, through the real facts reader and the
// real resolver, with synthetic accounts, catalogs and usage readings. No provider is started.
const OPUS = "claude-opus-4-6";
const SONNET = "claude-sonnet-4-6";
const LABELS: Record<string, string> = { [OPUS]: "Opus", [SONNET]: "Sonnet", astra: "Astra" };
const now = Date.parse("2026-12-10T22:00:00.000Z");
const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString();

function claudeReading(providerId: string, opusUsed: number, sonnetUsed: number) {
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
        usedPct: sonnetUsed,
        remainingPct: 100 - sonnetUsed,
        resetsAt: iso(600),
      },
    ],
    balances: [],
    error: null,
  };
}

function codexReading(providerId: string, used: number) {
  return {
    providerId,
    displayName: providerId,
    status: "available" as const,
    planLabel: "pro",
    fetchedAt: iso(-1),
    details: [],
    windows: [
      { id: "primary", label: "5h", usedPct: used, remainingPct: 100 - used, resetsAt: iso(120) },
    ],
    balances: [],
    error: null,
  };
}

function entry(provider: string, models: string[], status = "ready") {
  return {
    provider,
    status,
    enabled: true,
    label: provider,
    models: models.map((id) => ({ provider, id, label: LABELS[id] ?? id })),
  };
}

function world(input: {
  order: string[] | null;
  providers: ReturnType<typeof entry>[];
  readings: unknown[];
  overrides?: Record<string, unknown>;
}): AccountOrderTurnOptions {
  const settings = {
    providers: {
      "claude-work": { extends: "claude", label: "Work" },
      "claude-home": { extends: "claude", label: "Home" },
      "codex-work": { extends: "codex", label: "Codex" },
      "gateway-account-studio": { extends: "claude", label: "Studio", gateway: { id: "studio" } },
      ...input.overrides,
    },
  };
  return {
    store: {
      read: async () =>
        input.order === null
          ? { kind: "empty" }
          : {
              kind: "stored",
              order: {
                version: 1,
                enabled: true,
                rows: input.order.map((account) => ({ account })),
              },
            },
    },
    getSettings: () => settings,
    readUsage: () => ({ fetchedAt: iso(-1), providers: input.readings }),
    readProviders: async () => input.providers,
    switchDependencies: {
      agentManager: { isAccountQuotaAllowed: async () => ({ allowed: true }) },
    },
    now: () => now,
  } as unknown as AccountOrderTurnOptions;
}

const planner = withProfileModels(
  { id: "shared-profile/claude/planner", name: "Planner", provider: "claude" },
  [
    { provider: "claude", model: OPUS, thinkingOptionId: "high" },
    { provider: "claude", model: SONNET, thinkingOptionId: "medium", modeId: "acceptEdits" },
  ],
);
const library: ProfileLibrary = {
  version: 2,
  profiles: [planner],
  defaultProfileId: null,
  aliases: {},
};
const built: AgentSessionConfig = {
  provider: "claude",
  model: OPUS,
  thinkingOptionId: "high",
  cwd: "/tmp/demo",
} as AgentSessionConfig;

async function launch(
  options: AccountOrderTurnOptions,
  profile = planner,
  policy?: OtherPayerPolicy,
  extra: { provider?: string; accountChosenByOwner?: boolean } = {},
) {
  return routeNewThreadProfile({
    config: { profileId: profile.id, ...extra },
    built: { ...built, model: profileModelsModel(profile) },
    settings: {
      ...(options.getSettings() as object),
      profileLibrary: { ...library, profiles: [profile] },
    } as never,
    readFacts: async ({ choices, cwd, explicitAccount }) => ({
      ...(await readProfileRouteFacts({ options, choices, cwd, policy, explicitAccount })),
      timeZone: "America/Los_Angeles",
    }),
  });
}
function profileModelsModel(profile: typeof planner) {
  return profile.model;
}

describe("step 5c demo: a new thread on a two-model profile", () => {
  it("runs the second model when no account in the order can run the first", async () => {
    const options = world({
      order: ["claude-work", "claude-home"],
      providers: [entry("claude-work", [OPUS, SONNET]), entry("claude-home", [OPUS, SONNET])],
      readings: [claudeReading("claude-work", 100, 30), claudeReading("claude-home", 100, 10)],
    });
    const config = await launch(options);
    console.log(
      `DEMO 5c: Planner (Opus, then Sonnet); Opus out on Work and Home -> ${config.provider} / ${config.model} / thinking ${config.thinkingOptionId} / mode ${config.modeId}`,
    );
    expect(config).toMatchObject({
      provider: "claude-work",
      model: SONNET,
      thinkingOptionId: "medium",
      modeId: "acceptEdits",
    });
  });

  it("keeps the first model, on the next account in order, while any account can run it", async () => {
    const options = world({
      order: ["claude-work", "claude-home"],
      providers: [entry("claude-work", [OPUS, SONNET]), entry("claude-home", [OPUS, SONNET])],
      readings: [claudeReading("claude-work", 100, 30), claudeReading("claude-home", 40, 10)],
    });
    const config = await launch(options);
    console.log(`DEMO 5c: Opus out on Work only -> ${config.provider} / ${config.model}`);
    expect(config).toMatchObject({
      provider: "claude-home",
      model: OPUS,
      thinkingOptionId: "high",
    });
  });

  it("holds with a reason the owner can read when no account can run any of its models", async () => {
    const options = world({
      order: ["claude-work"],
      providers: [entry("claude-work", [OPUS, SONNET])],
      readings: [claudeReading("claude-work", 100, 100)],
    });
    const error = await launch(options).catch((caught: unknown) => caught);
    console.log(`DEMO 5c: everything out -> ${(error as Error).message}`);
    expect(error).toBeInstanceOf(ProfileLaunchError);
    expect((error as Error).message).toBe(
      "No account can run Planner right now. Opus: Work is out. Sonnet: Work is out. Earliest reset: 7:00 pm.",
    );
    // The machine facts stay on the error.
    expect((error as ProfileRouteHoldError).hold).toMatchObject({
      reason: "no-route",
      earliestResetAt: "2026-12-11T03:00:00.000Z",
      models: [
        { model: OPUS, accounts: [{ account: "claude-work", reason: "out" }] },
        { model: SONNET, accounts: [{ account: "claude-work", reason: "out" }] },
      ],
    });
  });
});

describe("the wall between profiles and the account-order mover", () => {
  it("places a new thread on a Codex account for a profile naming a Codex model", async () => {
    const codexFirst = withProfileModels(
      { id: "shared-profile/codex/reviewer", name: "Reviewer", provider: "codex" },
      [
        { provider: "codex", model: "astra" },
        { provider: "claude", model: SONNET },
      ],
    );
    const options = world({
      order: ["claude-work", "codex-work"],
      providers: [entry("claude-work", [OPUS, SONNET]), entry("codex-work", ["astra"])],
      readings: [claudeReading("claude-work", 10, 10), codexReading("codex-work", 20)],
    });
    const config = await launch(options, codexFirst, "quota-gate");
    expect(config).toMatchObject({ provider: "codex-work", model: "astra" });
    // Under "pinned-only" the unpinned Codex account is skipped and the Claude model runs.
    const pinnedOnly = await launch(options, codexFirst, "pinned-only");
    expect(pinnedOnly).toMatchObject({ provider: "claude-work", model: SONNET });
  });

  it("never picks a gateway the profile does not name, and runs one it names", async () => {
    const unnamed = world({
      order: ["gateway-account-studio", "claude-work"],
      providers: [entry("gateway-account-studio", [OPUS]), entry("claude-work", [SONNET])],
      readings: [claudeReading("claude-work", 0, 10)],
    });
    expect(await launch(unnamed)).toMatchObject({ provider: "claude-work", model: SONNET });

    const named = withProfileModels(
      { id: "shared-profile/claude/studio", name: "Studio", provider: "claude" },
      [
        { provider: "gateway-account-studio", model: OPUS },
        { provider: "claude", model: SONNET },
      ],
    );
    expect(await launch(unnamed, named)).toMatchObject({
      provider: "gateway-account-studio",
      model: OPUS,
    });
  });
});

describe("the hold message the owner reads", () => {
  it("groups accounts with the same reason and uses the catalog's labels", async () => {
    const options = world({
      order: ["claude-work", "claude-home"],
      providers: [entry("claude-work", [OPUS, SONNET]), entry("claude-home", [OPUS])],
      readings: [claudeReading("claude-work", 100, 100), claudeReading("claude-home", 100, 10)],
    });
    const message = await launch(options).catch((error: unknown) => (error as Error).message);
    expect(message).toBe(
      "No account can run Planner right now. Opus: Work and Home are out. Sonnet: Work is out. Earliest reset: 7:00 pm.",
    );
  });

  it("names a reset on another day by its weekday, in the owner's time zone", () => {
    const text = describeHold(
      planner,
      {
        kind: "hold",
        reason: "no-route",
        earliestResetAt: "2026-12-12T03:00:00.000Z",
        models: [{ model: OPUS, offered: false, accounts: [] }],
      },
      { model: (id) => LABELS[id] ?? id, timeZone: "America/Los_Angeles", nowMs: now },
    );
    expect(text).toBe(
      "No account can run Planner right now. Opus: no account offers it. Earliest reset: Fri 7:00 pm.",
    );
  });
});

describe("step 5d demo: a single-model profile follows the account order", () => {
  // A migrated profile stores its model's provider as the provider type (one profile for every
  // account of that type), so the owner's order names the account.
  const fableH = withProfileModels(
    { id: "shared-profile/claude/fable-h", name: "Fable H", provider: "claude" },
    [{ provider: "claude", model: OPUS, thinkingOptionId: "high" }],
  );
  const both = (homeUsed: number, workUsed: number) =>
    world({
      order: ["claude-home", "claude-work"],
      providers: [entry("claude-home", [OPUS]), entry("claude-work", [OPUS])],
      readings: [
        claudeReading("claude-home", homeUsed, 0),
        claudeReading("claude-work", workUsed, 0),
      ],
    });
  const pickWork = { provider: "claude-work", accountChosenByOwner: true };

  it("starts on the first account in the order with room", async () => {
    const config = await launch(both(10, 10), fableH);
    console.log(`DEMO 5d: Fable H, order Home then Work, both have room -> ${config.provider}`);
    expect(config).toMatchObject({
      provider: "claude-home",
      model: OPUS,
      thinkingOptionId: "high",
    });
  });

  it("moves to the next account when the first is out", async () => {
    const config = await launch(both(100, 10), fableH);
    console.log(`DEMO 5d: Home out -> ${config.provider}`);
    expect(config).toMatchObject({ provider: "claude-work", model: OPUS });
  });

  it("holds with the readable message when every account is out, with no other model", async () => {
    const error = await launch(both(100, 100), fableH).catch((caught: unknown) => caught);
    console.log(`DEMO 5d: both out -> ${(error as Error).message}`);
    expect((error as Error).message).toBe(
      "No account can run Fable H right now. Opus: Home and Work are out. Earliest reset: 7:00 pm.",
    );
  });

  it("uses the account the owner picked, even when an earlier one in the order has room", async () => {
    const config = await launch(both(10, 10), fableH, undefined, pickWork);
    console.log(`DEMO 5d: owner picked Work, Home has room -> ${config.provider}`);
    expect(config).toMatchObject({ provider: "claude-work", model: OPUS });
  });

  it("holds, naming the picked account, rather than switching to another", async () => {
    const error = await launch(both(10, 100), fableH, undefined, pickWork).catch(
      (caught: unknown) => caught,
    );
    expect((error as Error).message).toBe(
      "No account can run Fable H right now. Opus: Work is out. Earliest reset: 7:00 pm.",
    );
  });

  it("follows the order when the account was filled in automatically", async () => {
    const config = await launch(both(10, 10), fableH, undefined, { provider: "claude-work" });
    expect(config.provider).toBe("claude-home");
  });

  it("with no saved order, uses the Settings order of accounts", async () => {
    const options = world({
      order: null,
      providers: [entry("claude-work", [OPUS]), entry("claude-home", [OPUS])],
      readings: [claudeReading("claude-work", 10, 0), claudeReading("claude-home", 10, 0)],
    });
    expect((await launch(options, fableH)).provider).toBe("claude-work");
  });

  it("never lets the per-launch flag reach the agent's config", async () => {
    const routed = await launch(both(10, 10), fableH, undefined, pickWork);
    expect("accountChosenByOwner" in routed).toBe(false);
    const unrouted = await routeNewThreadProfile({
      config: pickWork,
      built: { ...built, accountChosenByOwner: true } as AgentSessionConfig,
      settings: undefined,
      readFacts: undefined,
    });
    expect("accountChosenByOwner" in unrouted).toBe(false);
  });
});
