import { withProfileModels, type AgentProfile } from "@getpaseo/protocol/agent-profile";
import { migrateToProfileLibrary } from "@getpaseo/protocol/profile-library-migration";
import { expect, test } from "vitest";
import {
  accounts as fixtureAccounts,
  localProfiles,
  perProviderPreferences,
} from "../../../../../protocol/tests/fixtures/profile-library-migration.js";
import {
  profileModelsForRoute,
  resolveSavedProfileRoute,
  type OfferedModel,
  type ProfileAccountFacts,
} from "./profile-route.js";

const NOW = Date.parse("2026-12-09T18:00:00Z");
const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";

const { library } = migrateToProfileLibrary({
  agentProfiles: localProfiles,
  sharedProviderPreferences: perProviderPreferences,
  providers: fixtureAccounts,
});

function saved(id: string): AgentProfile {
  const profile = library.profiles.find((candidate) => candidate.id === id);
  if (!profile) throw new Error(`fixture profile ${id} is missing`);
  return profile;
}

function offer(model: string, remainingPct: number): OfferedModel {
  return {
    model,
    guaranteed: true,
    usage: {
      fetchedAt: new Date(NOW - 60_000).toISOString(),
      windows: [{ id: "weekly", label: "Weekly", remainingPct, resetsAt: null }],
    },
    stop: null,
  };
}

function account(ref: string, models: readonly OfferedModel[]): ProfileAccountFacts {
  return {
    ref,
    providerId: ref,
    providerType: "claude",
    ready: true,
    payer: "plan",
    models,
  };
}

function resolve(profile: AgentProfile, rows: readonly ProfileAccountFacts[]) {
  return resolveSavedProfileRoute(profile, {
    order: null,
    accounts: rows,
    explicitAccount: null,
    currentProviderType: null,
    nowMs: NOW,
  });
}

const personalOutOfOpus = account("personal", [offer(OPUS, 0), offer(SONNET, 60)]);
const spare = account("spare", [offer(OPUS, 70), offer(SONNET, 70)]);

test("a migrated exact profile maps to its one model and stays exact", () => {
  const planner = saved("shared-profile/claude/planner");
  expect(profileModelsForRoute(planner)).toEqual({
    kind: "single",
    models: [{ model: OPUS, provider: "claude" }],
  });
  expect(resolve(planner, [personalOutOfOpus, spare])).toMatchObject({
    kind: "run",
    account: "spare",
    model: OPUS,
  });
  expect(resolve(planner, [personalOutOfOpus])).toMatchObject({ kind: "hold", reason: "no-route" });
});

test("an ordered profile follows model order, then account order", () => {
  const planner = withProfileModels(saved("shared-profile/claude/planner"), [
    { provider: "claude", model: OPUS },
    { provider: "claude", model: SONNET },
  ]);
  expect(profileModelsForRoute(planner)?.kind).toBe("multi");
  expect(resolve(planner, [personalOutOfOpus, spare])).toMatchObject({
    kind: "run",
    account: "spare",
    model: OPUS,
  });
  expect(resolve(planner, [personalOutOfOpus])).toMatchObject({
    kind: "run",
    account: "personal",
    model: SONNET,
  });
});

test("a saved subscription line uses the first eligible account of its provider family", () => {
  const reviewer = saved("review-bot");
  expect(profileModelsForRoute(reviewer)).toEqual({
    kind: "single",
    models: [{ model: OPUS, provider: "claude-work" }],
  });
  const work = { ...account("work", [offer(OPUS, 50)]), providerId: "claude-work" };
  expect(resolve(reviewer, [account("personal", [offer(OPUS, 90)]), work])).toMatchObject({
    kind: "run",
    account: "personal",
  });
});

test("a migrated inherit profile holds until the caller names a model", () => {
  const scratch = saved("shared-profile/opencode/scratch");
  expect(profileModelsForRoute(scratch)).toBeNull();
  expect(resolve(scratch, [spare])).toEqual({
    kind: "hold",
    reason: "needs-model",
    models: [],
    earliestResetAt: null,
  });
});
