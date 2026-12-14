import { describe, expect, it } from "vitest";
import {
  LAST_USED_PROFILE_STORAGE_KEY,
  launchedProfile,
  lastUsedProfileFor,
  readLastUsedProfile,
  recordLastUsedProfile,
  rememberedAccountFor,
} from "./last-used-profile";
import * as atB83e25ed2 from "./last-used-profile.b83e25ed2";

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: async (key: string) => items.get(key) ?? null,
    setItem: async (key: string, value: string) => void items.set(key, value),
    removeItem: async (key: string) => void items.delete(key),
  };
}

describe("last-used profile storage", () => {
  it("starts empty after an update, so the last-used provider still decides", async () => {
    const storage = memoryStorage({
      "@paseo:create-agent-preferences": JSON.stringify({ provider: "claude-work" }),
    });
    expect(await readLastUsedProfile(storage)).toEqual({ version: 1 });
  });

  it("remembers the profile of the most recent thread under its own key", async () => {
    const storage = memoryStorage();
    await recordLastUsedProfile("shared-profile/claude/planner", "claude", storage);
    await recordLastUsedProfile("shared-profile/codex/fast-worker", "codex", storage);
    expect((await readLastUsedProfile(storage)).overall).toBe("shared-profile/codex/fast-worker");
    expect([...storage.items.keys()]).toEqual([LAST_USED_PROFILE_STORAGE_KEY]);
  });

  it("forgets the profile when a thread launches on an account's own defaults", async () => {
    const storage = memoryStorage();
    await recordLastUsedProfile("shared-profile/claude/planner", "claude", storage);
    await recordLastUsedProfile(undefined, "claude", storage);
    expect((await readLastUsedProfile(storage)).overall).toBeUndefined();
  });

  it("keeps fields a newer app wrote, so a rollback and return lose nothing", async () => {
    const storage = memoryStorage({
      [LAST_USED_PROFILE_STORAGE_KEY]: JSON.stringify({ version: 1, future: "kept" }),
    });
    await recordLastUsedProfile("p-overall", "claude", storage);
    expect(JSON.parse(storage.items.get(LAST_USED_PROFILE_STORAGE_KEY)!)).toEqual({
      version: 1,
      future: "kept",
      overall: "p-overall",
      subscription: "p-overall",
    });
  });

  it("treats an unreadable value as nothing remembered", async () => {
    const storage = memoryStorage({ [LAST_USED_PROFILE_STORAGE_KEY]: "{not json" });
    expect(await readLastUsedProfile(storage)).toEqual({ version: 1 });
  });
});

describe("last used overall or on a subscription", () => {
  it("a gateway thread changes what is last used overall, not on a subscription", async () => {
    const storage = memoryStorage();
    await recordLastUsedProfile("shared-profile/claude/planner", "claude-work", storage);
    await recordLastUsedProfile("shared-profile/claude/deep-work", "gateway-account-7", storage);
    const lastUsed = await readLastUsedProfile(storage);
    expect(lastUsedProfileFor(lastUsed, "overall")).toBe("shared-profile/claude/deep-work");
    expect(lastUsedProfileFor(lastUsed, "subscription")).toBe("shared-profile/claude/planner");
    expect(lastUsedProfileFor(lastUsed, undefined)).toBe("shared-profile/claude/deep-work");
  });

  it("switching the setting back and forth needs nothing re-recorded", async () => {
    const storage = memoryStorage();
    await recordLastUsedProfile("p-sub", "codex", storage);
    await recordLastUsedProfile("p-gateway", "gateway-account-1", storage);
    const lastUsed = await readLastUsedProfile(storage);
    expect([
      lastUsedProfileFor(lastUsed, "subscription"),
      lastUsedProfileFor(lastUsed, "overall"),
      lastUsedProfileFor(lastUsed, "subscription"),
    ]).toEqual(["p-sub", "p-gateway", "p-sub"]);
  });
});

describe("a later app's last-used value (N12)", () => {
  it("is left untouched: read as nothing remembered, and never written over", async () => {
    const later = JSON.stringify({
      version: 2,
      overall: "shared-profile/claude/planner",
      extra: 1,
    });
    const storage = memoryStorage({ [LAST_USED_PROFILE_STORAGE_KEY]: later });
    expect(await readLastUsedProfile(storage)).toEqual({ version: 1 });
    await recordLastUsedProfile("shared-profile/codex/fast-worker", "codex", storage);
    expect(storage.items.get(LAST_USED_PROFILE_STORAGE_KEY)).toBe(later);
  });
});

describe("what a launch remembers (S4)", () => {
  it("records the account and profile the daemon created, not the request's", () => {
    // The composer asked for Work; routing created the agent on Home, on the same profile.
    expect(
      launchedProfile(
        { provider: "claude-home", profile: { id: "shared-profile/claude/planner" } },
        "shared-profile/claude/planner",
        "claude-work",
      ),
    ).toEqual(["shared-profile/claude/planner", "claude-home"]);
    // A gateway route created with no profile: the profile half is forgotten, as for any
    // launch on an account's defaults.
    expect(launchedProfile({ provider: "gateway-account-studio" }, undefined, "claude")).toEqual([
      undefined,
      "gateway-account-studio",
    ]);
  });

  it("keeps the request's profile when an older daemon omits it on the created agent", () => {
    expect(
      launchedProfile({ provider: "claude-work" }, "shared-profile/claude/planner", "claude-work"),
    ).toEqual(["shared-profile/claude/planner", "claude-work"]);
  });
});

describe("the pay-per-use account the last thread ran on", () => {
  const GATEWAY = "gateway-account-studio";

  it("is kept with the overall half when the thread ran on a pay-per-use account", async () => {
    const storage = memoryStorage();
    await recordLastUsedProfile("shared-profile/claude/default", GATEWAY, storage);
    const value = await readLastUsedProfile(storage);
    expect(value).toMatchObject({
      overall: "shared-profile/claude/default",
      overallAccount: GATEWAY,
    });
    expect(rememberedAccountFor(value, "overall")).toBe(GATEWAY);
    expect(rememberedAccountFor(value, undefined)).toBe(GATEWAY);
    // "Last used subscription" never restores a pay-per-use account.
    expect(rememberedAccountFor(value, "subscription")).toBeUndefined();
  });

  it("is cleared by a thread that ran on a subscription account", async () => {
    const storage = memoryStorage();
    await recordLastUsedProfile("shared-profile/claude/default", GATEWAY, storage);
    await recordLastUsedProfile("shared-profile/claude/default", "claude-home", storage);
    const value = await readLastUsedProfile(storage);
    expect(value).not.toHaveProperty("overallAccount");
    expect(rememberedAccountFor(value, "overall")).toBeUndefined();
  });

  it("is not written over a value from a later app", async () => {
    const later = JSON.stringify({ version: 2, overall: "x", somethingNew: true });
    const storage = memoryStorage({ [LAST_USED_PROFILE_STORAGE_KEY]: later });
    await recordLastUsedProfile("shared-profile/claude/default", GATEWAY, storage);
    expect(storage.items.get(LAST_USED_PROFILE_STORAGE_KEY)).toBe(later);
  });

  it("is accepted and kept by the version-1 store as it was at b83e25ed2", async () => {
    const storage = memoryStorage();
    await recordLastUsedProfile("shared-profile/claude/default", GATEWAY, storage);
    // That earlier profiles build reads the new value and records a thread of its own.
    expect((await atB83e25ed2.readLastUsedProfile(storage)).overallAccount).toBe(GATEWAY);
    await atB83e25ed2.recordLastUsedProfile("shared-profile/claude/planner", GATEWAY, storage);
    const value = await readLastUsedProfile(storage);
    expect(value).toMatchObject({
      overall: "shared-profile/claude/planner",
      overallAccount: GATEWAY,
    });
  });
});
