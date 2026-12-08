import type { PreviewGallery, PreviewVersion, PreviewsAction } from "@getpaseo/protocol/previews";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import { useFetchQuery } from "@/data/query";
import { useReportActionError } from "@/hooks/use-action-error";
import {
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
  useHostRuntimeSnapshot,
  useHosts,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { resolveDaemonDownloadTarget } from "@/stores/download-store";
import { buildPairUrl, withRating } from "./model";
import { openBrowserLater, type BrowserTarget } from "./open-browser";

export function previewsQueryKey(serverId: string, agentId: string) {
  return ["previews", serverId, agentId] as const;
}

export function globalLivePreviewsQueryKey(serverId: string) {
  return ["previews", "globalLiveUrls", serverId] as const;
}

export function usePreviewsSupported(serverId: string): boolean {
  return useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.previews === true,
  );
}

export function useArtifactsV2Supported(serverId: string): boolean {
  return useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.artifactsV2 === true,
  );
}

/**
 * The daemon's HTTP origin for thumbnails, snapshots and pairing. Only a direct TCP connection
 * has one; relay and local socket connections return null and the card shows placeholders.
 */
export function usePreviewsHttpBase(serverId: string): string | null {
  const hosts = useHosts();
  const activeConnectionId = useHostRuntimeSnapshot(serverId)?.activeConnectionId ?? null;
  return useMemo(() => {
    const profile = hosts.find((host) => host.serverId === serverId);
    return resolveDaemonDownloadTarget(profile, activeConnectionId)?.baseUrl ?? null;
  }, [activeConnectionId, hosts, serverId]);
}

/**
 * The previews of one thread's workspace. The daemon scopes the list to the workspace of
 * the thread that asks, so nothing from another workspace reaches the app. It is fetched on mount,
 * a `previews.changed` notice or a resubscription after a reconnect refetches it, each action's
 * response replaces it, and conversation tiles and links refetch it when a version they name is
 * missing.
 */
export function usePreviewsGallery(serverId: string, agentId: string, enabled: boolean) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();
  const queryKey = previewsQueryKey(serverId, agentId);
  const query = useFetchQuery({
    dataShape: "value",
    staleTimeMs: 30_000,
    queryKey,
    enabled: enabled && connected && client !== null,
    queryFn: async (): Promise<PreviewGallery> => {
      if (!client) throw new Error("Reconnect to load previews.");
      return client.listPreviews(agentId);
    },
  });
  useEffect(() => {
    if (!enabled || !client || !connected) return;
    return followPreviewChanges(client, queryClient, previewsQueryKey(serverId, agentId));
  }, [agentId, client, connected, enabled, queryClient, serverId]);
  return query;
}

/**
 * Refetches a gallery when the daemon reports a newer revision. The listener reads the notice
 * however it arrives; the subscription asks hosts that deliver it only to subscribers. When the
 * subscription is restored after a reconnect, notices sent meanwhile were missed, so it refetches.
 */
function followPreviewChanges(
  client: NonNullable<ReturnType<typeof useHostRuntimeClient>>,
  queryClient: ReturnType<typeof useQueryClient>,
  queryKey: readonly unknown[],
): () => void {
  const stopListening = client.on("previews.changed", ({ payload }) => {
    const current = queryClient.getQueryData<PreviewGallery>(queryKey);
    if (current && current.revision >= payload.revision) return;
    void queryClient.invalidateQueries({ queryKey });
  });
  const observation = client.observePreviewChanges();
  let attached = false;
  observation?.subscribe({
    snapshot: () => {
      if (attached) void queryClient.invalidateQueries({ queryKey });
      attached = true;
    },
    update: () => {},
  });
  return () => {
    stopListening();
    void observation?.release().catch(() => undefined);
  };
}

/**
 * Live preview URL metadata registered across every workspace on one host. Used to enrich
 * the global Live Previews sidebar accordion with agent-authored titles and descriptions.
 */
export function useGlobalLivePreviews(serverId: string, enabled: boolean) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();
  const queryKey = globalLivePreviewsQueryKey(serverId);
  const query = useFetchQuery({
    dataShape: "value",
    staleTimeMs: 30_000,
    queryKey,
    enabled: enabled && connected && client !== null,
    queryFn: async (): Promise<PreviewGallery> => {
      if (!client) return { revision: 0, versions: [], variantSets: [] };
      return client.listGlobalLivePreviews();
    },
  });
  useEffect(() => {
    if (!enabled || !client || !connected) return;
    return followPreviewChanges(client, queryClient, globalLivePreviewsQueryKey(serverId));
  }, [client, connected, enabled, queryClient, serverId]);
  return query;
}

/**
 * Owner actions on the gallery. Ratings apply optimistically and roll back on failure; every
 * failure is reported as a toast, like the Open questions card.
 */
export function usePreviewsActions(serverId: string, agentId: string, httpBase: string | null) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();
  const reportError = useReportActionError();
  const queryKey = useMemo(() => previewsQueryKey(serverId, agentId), [agentId, serverId]);

  const store = useCallback(
    (gallery: PreviewGallery) => {
      const current = queryClient.getQueryData<PreviewGallery>(queryKey);
      if (!current || gallery.revision >= current.revision)
        queryClient.setQueryData(queryKey, gallery);
    },
    [queryClient, queryKey],
  );

  const mutation = useMutation({
    mutationFn: async (action: PreviewsAction) => {
      if (!client || !connected) throw new Error("Reconnect to change previews.");
      return client.previewsAction(action, agentId);
    },
    onMutate: async (action) => {
      if (action.kind !== "rate") return { previous: undefined };
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<PreviewGallery>(queryKey);
      if (previous)
        queryClient.setQueryData(queryKey, withRating(previous, action.versionId, action.rating));
      return { previous };
    },
    onSuccess: (result) => store(result.gallery),
    onError: (error, _action, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
      reportError(error);
    },
    retry: false,
  });

  const { mutate } = mutation;
  const openInBrowser = useCallback(
    (version: PreviewVersion, openedTarget?: BrowserTarget) => {
      if (!client || !connected || !httpBase) {
        openedTarget?.cancel();
        reportError(new Error("Opening previews needs a direct connection to this host."));
        return;
      }
      // Open the tab during the tap, before the ticket round trip spends the user activation. A
      // caller that had to look the version up first opened it already.
      const target = openedTarget ?? openBrowserLater();
      client
        .previewsAction({ kind: "ticket" }, agentId)
        .then(({ ticket }) => {
          if (!ticket) throw new Error("The host did not issue a browser ticket.");
          return target.go(buildPairUrl(httpBase, ticket, version));
        })
        .catch((error: unknown) => {
          target.cancel();
          reportError(error);
        });
    },
    [agentId, client, connected, httpBase, reportError],
  );

  const pendingKind = mutation.isPending ? mutation.variables?.kind : undefined;
  return {
    canAct: connected && client !== null,
    pending: mutation.isPending,
    pendingKind,
    act: mutate,
    openInBrowser,
  };
}

export type PreviewsActions = ReturnType<typeof usePreviewsActions>;
