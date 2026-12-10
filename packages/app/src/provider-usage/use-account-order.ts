import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AccountOrderSchema,
  type AccountOrder,
  type AccountOrderState,
} from "@getpaseo/protocol/account-order";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

type OrderClient = Pick<DaemonClient, "getAccountOrder" | "setAccountOrder">;

export function accountOrderQueryKey(serverId: string | null) {
  return ["accountOrder", serverId] as const;
}

/** The stored order this app can edit; a later version or a broken file reads as unusable. */
export interface AccountOrderReading {
  order: AccountOrder | null;
  revision: number | null;
  /** Why the stored order cannot be used or edited here; null when it can. */
  problem: string | null;
}

export function readAccountOrderState(state: AccountOrderState): AccountOrderReading {
  if (state.problem) return { order: null, revision: state.revision, problem: state.problem };
  if (state.order === null) return { order: null, revision: state.revision, problem: null };
  const parsed = AccountOrderSchema.safeParse(state.order);
  if (!parsed.success) {
    return {
      order: null,
      revision: state.revision,
      problem: "This order was saved by a newer Vorteo. Update this app to change it.",
    };
  }
  return { order: parsed.data, revision: state.revision, problem: null };
}

export function accountOrderQueryOptions(input: {
  serverId: string | null;
  client: OrderClient | null;
  enabled: boolean;
}) {
  return {
    queryKey: accountOrderQueryKey(input.serverId),
    queryFn: async () => {
      if (!input.client) throw new Error("Host unavailable");
      return readAccountOrderState(await input.client.getAccountOrder());
    },
    enabled: input.enabled,
    dataShape: "value" as const,
    staleTimeMs: 30_000,
    retry: false as const,
    refetchOnWindowFocus: false as const,
  };
}

export interface UseAccountOrder {
  /** The host keeps an account order (feature `accountOrder`). */
  supported: boolean;
  reading: AccountOrderReading | null;
  loadError: string | null;
  saving: boolean;
  saveError: string | null;
  save: (order: AccountOrder | null) => Promise<boolean>;
}

export function useAccountOrder(serverId: string | null): UseAccountOrder {
  const hostId = serverId ?? "";
  const client = useHostRuntimeClient(hostId);
  const connected = useHostRuntimeIsConnected(hostId);
  const supported = useHostFeature(serverId, "accountOrder");
  return useAccountOrderWithClient({ serverId, client, connected, supported });
}

/** The order's read and save against a given host client, for the hook above and fixtures. */
export function useAccountOrderWithClient({
  serverId,
  client,
  connected,
  supported,
}: {
  serverId: string | null;
  client: OrderClient | null;
  connected: boolean;
  supported: boolean;
}): UseAccountOrder {
  const cache = useQueryClient();
  const options = useMemo(
    () =>
      accountOrderQueryOptions({
        serverId,
        client,
        enabled: Boolean(serverId && client && connected && supported),
      }),
    [serverId, client, connected, supported],
  );
  const query = useFetchQuery(options);
  const [saving, setSaving] = useState(false);
  // A refused save's message, kept only while the order it reloaded is the one on screen.
  const [failure, setFailure] = useState<{ message: string; revision: number | null } | null>(null);
  const revision = query.data?.revision ?? null;
  const save = useCallback(
    async (order: AccountOrder | null) => {
      if (!client) return false;
      setSaving(true);
      setFailure(null);
      try {
        const next = readAccountOrderState(await client.setAccountOrder(order, revision));
        cache.setQueryData(options.queryKey, next);
        return true;
      } catch (error) {
        // A stale revision means another device changed it: show theirs before trying again.
        const message = error instanceof Error ? error.message : String(error);
        await cache.invalidateQueries({ queryKey: options.queryKey });
        const reloaded = cache.getQueryData<AccountOrderReading>(options.queryKey);
        setFailure({ message, revision: reloaded?.revision ?? null });
        return false;
      } finally {
        setSaving(false);
      }
    },
    [cache, client, options.queryKey, revision],
  );
  return {
    supported,
    reading: query.data ?? null,
    loadError: query.error ? query.error.message : null,
    saving,
    saveError:
      failure && failure.revision === (query.data?.revision ?? null) ? failure.message : null,
    save,
  };
}
