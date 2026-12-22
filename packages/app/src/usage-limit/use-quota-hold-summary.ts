import { useCallback, useContext, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { hashKey, QueryClientContext } from "@tanstack/react-query";
import type { GetProvidersSnapshotResponseMessage } from "@getpaseo/protocol/messages";
import type { WorkspaceQuotaHold } from "@getpaseo/protocol/usage-limit";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { formatUsageLimitHoldSummary, type UsageLimitHoldSummary } from "./model";

type ProvidersSnapshotPayload = GetProvidersSnapshotResponseMessage["payload"];

const NOOP_UNSUBSCRIBE = () => {};

/**
 * Resolves the provider display label (passively subscribed to the cached providers snapshot when
 * mounted inside a QueryClientProvider, with zero network fetches) and concise reset-time summary
 * for an actively quota-held sidebar row, thread line, or hover card.
 */
export function useQuotaHoldSummary(input: {
  serverId: string | undefined;
  quotaHold: WorkspaceQuotaHold | null | undefined;
  enabled: boolean;
}): UsageLimitHoldSummary | null {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const provider = input.enabled ? input.quotaHold?.provider : undefined;
  const serverId = input.enabled && provider ? input.serverId : undefined;
  const queryHash = serverId ? hashKey(providersSnapshotQueryKey(serverId, null)) : null;

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!queryClient || !queryHash) return NOOP_UNSUBSCRIBE;
      return queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === queryHash) {
          onStoreChange();
        }
      });
    },
    [queryClient, queryHash],
  );

  const getSnapshot = useCallback((): ProvidersSnapshotPayload | undefined => {
    if (!queryClient || !serverId) return undefined;
    return queryClient.getQueryData<ProvidersSnapshotPayload>(
      providersSnapshotQueryKey(serverId, null),
    );
  }, [queryClient, serverId]);

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (!input.enabled) return null;
  const account = provider
    ? snapshot?.entries.find((entry) => entry.provider === provider)?.label
    : undefined;
  return formatUsageLimitHoldSummary({
    resetsAt: input.quotaHold?.resetsAt,
    account,
    clock: { now: new Date() },
    t,
  });
}
