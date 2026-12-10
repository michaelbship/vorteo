import { describe, expect, it } from "vitest";
import {
  LAST_USED_PROFILE_STORAGE_KEY,
  readLastUsedProfile,
  recordLastUsedProfile,
} from "./last-used-profile";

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
    await recordLastUsedProfile("shared-profile/claude/planner", storage);
    await recordLastUsedProfile("shared-profile/codex/fast-worker", storage);
    expect((await readLastUsedProfile(storage)).overall).toBe("shared-profile/codex/fast-worker");
    expect([...storage.items.keys()]).toEqual([LAST_USED_PROFILE_STORAGE_KEY]);
  });

  it("forgets the profile when a thread launches on an account's own defaults", async () => {
    const storage = memoryStorage();
    await recordLastUsedProfile("shared-profile/claude/planner", storage);
    await recordLastUsedProfile(undefined, storage);
    expect((await readLastUsedProfile(storage)).overall).toBeUndefined();
  });

  it("keeps fields a newer app wrote, so a rollback and return lose nothing", async () => {
    const storage = memoryStorage({
      [LAST_USED_PROFILE_STORAGE_KEY]: JSON.stringify({ version: 1, subscription: "p-sub" }),
    });
    await recordLastUsedProfile("p-overall", storage);
    expect(JSON.parse(storage.items.get(LAST_USED_PROFILE_STORAGE_KEY)!)).toEqual({
      version: 1,
      subscription: "p-sub",
      overall: "p-overall",
    });
  });

  it("treats an unreadable value as nothing remembered", async () => {
    const storage = memoryStorage({ [LAST_USED_PROFILE_STORAGE_KEY]: "{not json" });
    expect(await readLastUsedProfile(storage)).toEqual({ version: 1 });
  });
});
