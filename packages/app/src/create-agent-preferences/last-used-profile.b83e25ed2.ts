// A frozen copy of the version-1 last-used store as it was at b83e25ed2, the first profiles
// build that wrote it. Only last-used-profile.test.ts reads it, to show that a value written by
// later code (with overallAccount) is accepted and kept by that reader. Do not update it.
import { z } from "zod";
import { readValidatedJson } from "@/storage/validated-storage";
import { isPayPerUseProvider } from "./preferences";

export const LAST_USED_PROFILE_STORAGE_KEY = "@paseo:last-used-profile";

export const LastUsedProfileSchema = z
  .object({
    version: z.literal(1),
    /** The profile of the most recent new thread, on any account. */
    overall: z.string().min(1).optional(),
    /**
     * The profile of the most recent new thread that launched on a subscription account; a
     * thread on a pay-per-use account (such as a model gateway) leaves it unchanged.
     */
    subscription: z.string().min(1).optional(),
  })
  .passthrough();
export type LastUsedProfile = z.infer<typeof LastUsedProfileSchema>;

const EMPTY: LastUsedProfile = { version: 1 };

export interface LastUsedProfileStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export async function readLastUsedProfile(
  storage: LastUsedProfileStorage,
): Promise<LastUsedProfile> {
  if (await storesLaterVersion(storage)) return EMPTY;
  return (
    (await readValidatedJson(storage, LAST_USED_PROFILE_STORAGE_KEY, LastUsedProfileSchema)) ??
    EMPTY
  );
}

/**
 * A value written by a later app (a version above 1). This app reads it as nothing remembered
 * and never writes over it, so a rollback does not erase what the later app keeps.
 */
async function storesLaterVersion(storage: LastUsedProfileStorage): Promise<boolean> {
  const raw = await storage.getItem(LAST_USED_PROFILE_STORAGE_KEY).catch(() => null);
  if (!raw) return false;
  try {
    const version = (JSON.parse(raw) as { version?: unknown } | null)?.version;
    return typeof version === "number" && version > 1;
  } catch {
    return false;
  }
}

/**
 * Remembers what a new thread launched on. A launch without a profile (an account's own
 * defaults) forgets the profile, so the next thread follows the last-used provider instead.
 * The subscription half changes only for a launch on a subscription account.
 */
export async function recordLastUsedProfile(
  profileId: string | undefined,
  provider: string | undefined,
  storage: LastUsedProfileStorage,
): Promise<LastUsedProfile> {
  if (await storesLaterVersion(storage)) return EMPTY;
  const current = await readLastUsedProfile(storage);
  const next: LastUsedProfile = { ...current, version: 1 };
  const halves: ("overall" | "subscription")[] =
    provider && isPayPerUseProvider(provider) ? ["overall"] : ["overall", "subscription"];
  for (const half of halves) {
    if (profileId) next[half] = profileId;
    else delete next[half];
  }
  await storage.setItem(LAST_USED_PROFILE_STORAGE_KEY, JSON.stringify(next));
  return next;
}
