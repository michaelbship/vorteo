import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { agentHistoryQueryKey, allAgentHistoryQueryRootKey } from "@/hooks/agent-history-query-key";
import { applyArchivedAgentCloseResults, readPendingState } from "@/hooks/use-archive-agent";
import { getHostRuntimeStore, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { toErrorMessage } from "@/utils/error-messages";
import {
  clearArchiveMutationFn,
  createArchiveFinishedSubagents,
  type ArchiveFinishedState,
  type ArchiveFinishedSubagents,
  type BulkArchiveMode,
} from "./archive-finished";
import { useProviderSubagentStore } from "./provider-store";
import { selectManagedSubagentLookup, type SubagentRow } from "./select";

export type {
  ArchiveFinishedResult,
  ArchiveFinishedStatus,
  BulkArchiveMode,
} from "./archive-finished";

export interface UseArchiveFinishedSubagentsInput {
  serverId: string;
  parentAgentId: string;
  rows: readonly SubagentRow[];
}

export interface ArchiveFinishedSubagentsCapability extends ArchiveFinishedState {
  archiveFinished: ArchiveFinishedSubagents["archiveFinished"];
  archiveBulkStopped: ArchiveFinishedSubagents["archiveBulkStopped"];
  /** The host's handshake is in, so it is known which archive Clear may use. */
  ready: boolean;
  dismissResult: ArchiveFinishedSubagents["dismissResult"];
}

export function useArchiveFinishedSubagents({
  serverId,
  parentAgentId,
  rows,
}: UseArchiveFinishedSubagentsInput): ArchiveFinishedSubagentsCapability {
  const queryClient = useQueryClient();
  // The archive kind is chosen when the mutation runs, from the handshake of the connection then
  // open, so a request paused offline cannot resume with a kind chosen before a reconnect.
  const { mutateAsync: clearArchive } = useMutation({
    mutationFn: clearArchiveMutationFn((workerServerId) => {
      const client = useSessionStore.getState().sessions[workerServerId]?.client;
      if (!client) return null;
      return {
        serverInfo: () => client.getLastServerInfoMessage(),
        archivePlain: (address) => client.archiveAgent(address.agentId),
        archiveGuarded: (address) =>
          client.archiveFinishedWorker(address.agentId, { serverId, agentId: parentAgentId }),
      };
    }),
  });
  const { mutateAsync: bulkGuardedArchive } = useMutation({
    mutationFn: async (input: { serverId: string; agentId: string; mode: BulkArchiveMode }) => {
      const client = useSessionStore.getState().sessions[input.serverId]?.client;
      if (!client) throw new Error("this app lost its connection");
      if (!client.getLastServerInfoMessage()) return { refused: "connecting" as const };
      return client.archiveFinishedWorker(
        input.agentId,
        { serverId, agentId: parentAgentId },
        input.mode,
      );
    },
  });
  const archiveFinished = useMemo<ArchiveFinishedSubagents>(
    () =>
      createArchiveFinishedSubagents([], {
        getManagedSubagent: (address) =>
          selectManagedSubagentLookup(
            useSessionStore.getState(),
            address,
            { serverId, agentId: parentAgentId },
            readPendingState(queryClient),
          ),
        archiveManagedSubagent: async (address, { guarded }) => {
          // The row stays where it is until the host has archived the worker.
          const result = await clearArchive({ ...address, guarded });
          if ("refused" in result) return { refused: result.refused };
          // Each archive reaches the store at once; the lists refresh once per host after Clear.
          applyArchivedAgentCloseResults({
            queryClient,
            serverId: address.serverId,
            results: [{ agentId: address.agentId, archivedAt: result.archivedAt }],
            invalidateQueries: false,
          });
          return { archived: true };
        },
        archiveBulkManagedSubagent: async (address, mode) => {
          const result = await bulkGuardedArchive({ ...address, mode });
          if ("refused" in result) return { refused: result.refused };
          applyArchivedAgentCloseResults({
            queryClient,
            serverId: address.serverId,
            results: [{ agentId: address.agentId, archivedAt: result.archivedAt }],
            invalidateQueries: false,
          });
          return { archived: true };
        },
        refreshManagedSubagent: async (address) => {
          const client = useSessionStore.getState().sessions[address.serverId]?.client;
          if (!client) throw new Error("this app lost its connection");
          const snapshot = (await client.fetchAgent(address.agentId))?.agent;
          const agent = snapshot ? normalizeAgentSnapshot(snapshot, address.serverId) : undefined;
          // No such thread on its host: the row goes. Otherwise the card takes the host's copy.
          getHostRuntimeStore().restoreAgentSnapshot(address.serverId, address.agentId, agent);
          return Boolean(agent && !agent.archivedAt);
        },
        onArchivedOn: (serverIds) => {
          for (const workerServerId of serverIds) {
            for (const queryKey of [
              ["sidebarAgentsList", workerServerId],
              ["allAgents", workerServerId],
              agentHistoryQueryKey(workerServerId),
              allAgentHistoryQueryRootKey(),
            ]) {
              void queryClient.invalidateQueries({ queryKey });
            }
          }
        },
        describeError: toErrorMessage,
        dismissProviderSubagents: (ids) => {
          useProviderSubagentStore.getState().hideFromTrack(serverId, parentAgentId, ids);
        },
      }),
    [bulkGuardedArchive, clearArchive, parentAgentId, queryClient, serverId],
  );
  const state = useSyncExternalStore(
    archiveFinished.subscribe,
    archiveFinished.getState,
    archiveFinished.getState,
  );

  useEffect(() => {
    archiveFinished.setRows(rows);
  }, [archiveFinished, rows]);

  const ready = useHostRuntimeIsConnected(serverId);
  return {
    ...state,
    archiveFinished: archiveFinished.archiveFinished,
    archiveBulkStopped: archiveFinished.archiveBulkStopped,
    dismissResult: archiveFinished.dismissResult,
    ready,
  };
}
