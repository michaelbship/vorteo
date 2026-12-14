import { useMemo } from "react";
import type { AccountOrderStatus } from "@getpaseo/protocol/account-order";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  accountOrderRefetchMs,
  accountOrderStatusQueryKey,
  currentAccountOrderStatus,
} from "./account-order-line";

type StatusClient = Pick<DaemonClient, "getAccountOrderStatus">;

export function accountOrderStatusQueryOptions(input: {
  serverId: string | null;
  client: StatusClient | null;
  enabled: boolean;
}) {
  return {
    queryKey: accountOrderStatusQueryKey(input.serverId),
    queryFn: async (): Promise<AccountOrderStatus> => {
      if (!input.client) throw new Error("Host unavailable");
      const { requestId: _requestId, ...status } = await input.client.getAccountOrderStatus();
      return status;
    },
    enabled: input.enabled,
    // Asked again each time the panel opens. While moves are on the answer changes with usage
    // readings, which refresh every minute; while they are off there is nothing to follow.
    refetchInterval: (query: { state: { data?: AccountOrderStatus } }) =>
      input.enabled ? accountOrderRefetchMs(query.state.data) : false,
    dataShape: "value" as const,
    staleTimeMs: 30_000,
    retry: false as const,
    refetchOnWindowFocus: false as const,
  };
}

export interface UseAccountOrderStatus {
  /** The host reports what its move rule sees (feature `accountOrderStatus`). */
  supported: boolean;
  status: AccountOrderStatus | null;
  error: string | null;
}

export function useAccountOrderStatus(serverId: string | null): UseAccountOrderStatus {
  const hostId = serverId ?? "";
  const client = useHostRuntimeClient(hostId);
  const connected = useHostRuntimeIsConnected(hostId);
  const supported = useHostFeature(serverId, "accountOrderStatus");
  return useAccountOrderStatusWithClient({ serverId, client, connected, supported });
}

/** The status read against a given host client, for the hook above and fixtures. */
export function useAccountOrderStatusWithClient({
  serverId,
  client,
  connected,
  supported,
}: {
  serverId: string | null;
  client: StatusClient | null;
  connected: boolean;
  supported: boolean;
}): UseAccountOrderStatus {
  const options = useMemo(
    () =>
      accountOrderStatusQueryOptions({
        serverId,
        client,
        enabled: Boolean(serverId && client && connected && supported),
      }),
    [serverId, client, connected, supported],
  );
  const query = useFetchQuery(options);
  return {
    supported,
    status: currentAccountOrderStatus({
      enabled: options.enabled,
      failed: query.isError,
      data: query.data,
    }),
    error: query.error ? query.error.message : null,
  };
}
