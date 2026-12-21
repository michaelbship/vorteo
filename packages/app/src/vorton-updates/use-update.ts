import { isDemoSession } from "@/demo/mode";
import { isIsolatedDemoPreview } from "@/demo/preview";
import type { QueryClient } from "@tanstack/react-query";
import Constants from "expo-constants";
import { useCallback } from "react";
import { useStore } from "zustand";
import { manualUpdateCheck } from "./manual-check";
import { useFetchQuery } from "@/data/query";

import { checkVortonUpdate } from "./check";

const sourceCommit: unknown = Constants.expoConfig?.extra?.vortonBuildCommit;
export const VORTON_BUILD_COMMIT =
  typeof sourceCommit === "string" && /^[a-f0-9]{40}$/.test(sourceCommit) ? sourceCommit : null;
const updatesEnabled = !isDemoSession() && !isIsolatedDemoPreview && VORTON_BUILD_COMMIT !== null;
const CHECK_INTERVAL = 30 * 60 * 1000;

export function vortonUpdateQueryKey(commit: string | null) {
  return ["vorton-update", commit] as const;
}

/**
 * Triggers a manual update check without mounting an automatic boot-time GitHub query.
 * Results populate the same React Query cache key and manual-check feedback store read by Maintenance.
 */
export function triggerVortonUpdateCheck(
  queryClient: QueryClient,
  options?: {
    commit?: string | null;
    enabled?: boolean;
    check?: typeof checkVortonUpdate;
  },
): void {
  const commit = options?.commit !== undefined ? options.commit : VORTON_BUILD_COMMIT;
  const enabled = options?.enabled !== undefined ? options.enabled : updatesEnabled;
  if (!enabled || !commit) return;
  const runCheck = options?.check ?? checkVortonUpdate;
  void manualUpdateCheck.check(() =>
    queryClient.fetchQuery({
      queryKey: vortonUpdateQueryKey(commit),
      queryFn: ({ signal }) => runCheck(commit, signal),
      staleTime: 0,
      retry: false,
    }),
  );
}

export function useVortonUpdate() {
  const feedback = useStore(manualUpdateCheck.store);
  const query = useFetchQuery({
    dataShape: "value",
    queryKey: vortonUpdateQueryKey(VORTON_BUILD_COMMIT),
    queryFn: ({ signal }) => {
      if (!VORTON_BUILD_COMMIT) throw new Error("This build has no source commit.");
      return checkVortonUpdate(VORTON_BUILD_COMMIT, signal);
    },
    enabled: updatesEnabled,
    staleTimeMs: CHECK_INTERVAL,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: false,
  });
  const { refetch } = query;
  const checkNow = useCallback(() => {
    if (!updatesEnabled) return;
    void manualUpdateCheck.check(async () => {
      const result = await refetch({ cancelRefetch: false });
      if (result.error) throw result.error;
      if (!result.data) throw new Error("Update check returned no result.");
      return result.data;
    });
  }, [refetch]);
  return { ...query, checkNow, feedback };
}
