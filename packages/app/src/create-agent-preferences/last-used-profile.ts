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
    /**
     * The account the most recent new thread ran on, kept only when that was a pay-per-use
     * account (a model gateway): under "Last used overall" the next thread opens there. A launch
     * on any other account clears it. Added 11 December in the same version 1: the key is new on
     * the profiles branch and is read by no installed build; the schema passes unknown keys, so
     * an earlier profiles build keeps it.
     */
    overallAccount: z.string().min(1).optional(),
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
  storage: LastUsedProfileStorage = AsyncStorage,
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
  if (provider && isPayPerUseProvider(provider)) next.overallAccount = provider;
  else delete next.overallAccount;
  await storage.setItem(LAST_USED_PROFILE_STORAGE_KEY, JSON.stringify(next));
  return next;
}

/**
 * The pay-per-use account the last new thread ran on, when "New threads open on" is "Last used
 * overall"; "Last used subscription" never restores one.
 */
export function rememberedAccountFor(
  lastUsed: LastUsedProfile | undefined,
  setting: NewThreadProvider | undefined,
): string | undefined {
  if (setting === "subscription") return undefined;
  const account = lastUsed?.overallAccount;
  return account && isPayPerUseProvider(account) ? account : undefined;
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
  queryClient: {
    setQueryData: (key: readonly unknown[], value: unknown) => unknown;
    cancelQueries?: (filters: { queryKey: readonly unknown[] }) => Promise<void>;
  },
  profileId: string | undefined,
  provider: string | undefined,
): Promise<void> {
  try {
    await queryClient.cancelQueries?.({ queryKey: QUERY_KEY });
    queryClient.setQueryData(QUERY_KEY, await recordLastUsedProfile(profileId, provider));
  } catch {
    // Best-effort client preference write: storage quota or access failures never break a launch.
  }
}

/**
 * The profile and account the daemon actually created. A daemon that predates the profile field
 * on the created agent omits it; then the request's profile stands.
 */
export function launchedProfile(
  created: { provider?: string; profile?: { id: string } } | null | undefined,
  requestedProfileId: string | undefined,
  requestedProvider: string | undefined,
): [profileId: string | undefined, provider: string | undefined] {
  return [created?.profile?.id ?? requestedProfileId, created?.provider ?? requestedProvider];
}
