import { beforeEach, describe, expect, it } from "vitest";
import AsyncStorage from "@/storage/app-storage";
import { FormPreferencesSchema } from "./preferences";
import {
  AsyncStorageCreateAgentPreferenceStorage,
  CREATE_AGENT_PREFERENCES_STORAGE_KEY,
  NEW_THREAD_PROVIDER_STORAGE_KEY,
} from "./storage";

/** The strict schema of an app build from before the new-thread setting. */
const OlderBuildSchema = FormPreferencesSchema.omit({
  newThreadProvider: true,
  lastSubscriptionProvider: true,
});

const saved = {
  provider: "gateway-account-71fca551",
  lastSubscriptionProvider: "claude",
  newThreadProvider: "overall" as const,
  providerPreferences: { claude: { model: "opus", mode: "plan" } },
  isolation: "worktree" as const,
};

async function stored(key: string): Promise<unknown> {
  const raw = await AsyncStorage.getItem(key);
  return raw === null ? null : JSON.parse(raw);
}

describe("create-agent preference storage", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it("keeps the main key readable by an older build and reads back every field", async () => {
    const storage = new AsyncStorageCreateAgentPreferenceStorage();
    await storage.write(saved);

    expect(OlderBuildSchema.safeParse(await stored(CREATE_AGENT_PREFERENCES_STORAGE_KEY))).toEqual({
      success: true,
      data: {
        provider: saved.provider,
        providerPreferences: saved.providerPreferences,
        isolation: saved.isolation,
      },
    });
    expect(await storage.read()).toEqual(saved);
  });

  it("survives a downgrade: the older build's write leaves the setting and drops a stale subscription", async () => {
    const storage = new AsyncStorageCreateAgentPreferenceStorage();
    await storage.write(saved);
    // The older build opens a thread on Codex and saves its own object over the main key.
    const older = OlderBuildSchema.parse(await stored(CREATE_AGENT_PREFERENCES_STORAGE_KEY));
    await AsyncStorage.setItem(
      CREATE_AGENT_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ ...older, provider: "codex" }),
    );

    expect(await new AsyncStorageCreateAgentPreferenceStorage().read()).toEqual({
      provider: "codex",
      newThreadProvider: "overall",
      providerPreferences: saved.providerPreferences,
      isolation: saved.isolation,
    });
  });

  it("moves fields a pre-release build kept in the main key into their own key", async () => {
    await AsyncStorage.setItem(CREATE_AGENT_PREFERENCES_STORAGE_KEY, JSON.stringify(saved));

    expect(await new AsyncStorageCreateAgentPreferenceStorage().read()).toEqual(saved);
    expect(
      OlderBuildSchema.safeParse(await stored(CREATE_AGENT_PREFERENCES_STORAGE_KEY)).success,
    ).toBe(true);
    expect(await stored(NEW_THREAD_PROVIDER_STORAGE_KEY)).toEqual({
      newThreadProvider: "overall",
      lastSubscriptionProvider: "claude",
      provider: saved.provider,
    });
  });

  it("reads nothing when nothing is stored", async () => {
    expect(await new AsyncStorageCreateAgentPreferenceStorage().read()).toBeNull();
  });
});
