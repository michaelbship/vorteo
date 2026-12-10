import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import { z } from "zod";
import AsyncStorage from "@/storage/app-storage";
import { readValidatedJson } from "@/storage/validated-storage";
import { isPayPerUseProvider, type NewThreadProvider } from "./preferences";

/**
 * The profile of the most recent new thread, under its own key so apps that predate it keep
 * reading their create-agent preferences unchanged, and ignore this one.
 */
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
const QUERY_KEY = ["last-used-profile"] as const;

export interface LastUsedProfileStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export async function readLastUsedProfile(
  storage: LastUsedProfileStorage = AsyncStorage,
): Promise<LastUsedProfile> {
  return (
    (await readValidatedJson(storage, LAST_USED_PROFILE_STORAGE_KEY, LastUsedProfileSchema)) ??
    EMPTY
  );
}

/**
 * Remembers what a new thread launched on. A launch without a profile (an account's own
 * defaults) forgets the profile, so the next thread follows the last-used provider instead.
 * The subscription half changes only for a launch on a subscription account.
 */
export async function recordLastUsedProfile(
  profileId: string | undefined,
  provider: string | undefined,
  storage: LastUsedProfileStorage = AsyncStorage,
): Promise<LastUsedProfile> {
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

/** The remembered profile the "New threads open on" setting picks. */
export function lastUsedProfileFor(
  lastUsed: LastUsedProfile | undefined,
  setting: NewThreadProvider | undefined,
): string | undefined {
  return setting === "subscription" ? lastUsed?.subscription : lastUsed?.overall;
}

export function useLastUsedProfile() {
  const queryClient = useQueryClient();
  const query = useFetchQuery({
    queryKey: QUERY_KEY,
    queryFn: () => readLastUsedProfile(),
    dataShape: "value",
    // Launches update it directly (setQueryData); a re-read now and then is cheap and local.
    staleTimeMs: 60_000,
  });
  const remember = useCallback(
    async (profileId: string | undefined, provider: string | undefined) => {
      queryClient.setQueryData(QUERY_KEY, await recordLastUsedProfile(profileId, provider));
    },
    [queryClient],
  );
  return { lastUsed: query.data, isLoading: query.isLoading, remember };
}

/** For launch paths outside React: records, then refreshes any mounted reader. */
export async function rememberLaunchedProfile(
  queryClient: { setQueryData: (key: readonly unknown[], value: unknown) => unknown },
  profileId: string | undefined,
  provider: string | undefined,
): Promise<void> {
  queryClient.setQueryData(QUERY_KEY, await recordLastUsedProfile(profileId, provider));
}
