import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { applyArchivedAgentCloseResults, setAgentArchiving } from "@/hooks/use-archive-agent";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import {
  clearArchiveMutationFn,
  createArchiveFinishedSubagents,
  type ArchiveFinishedState,
  type ArchiveFinishedSubagents,
} from "./archive-finished";
import { useProviderSubagentStore } from "./provider-store";
import { selectManagedWorkerFacts, type SubagentRow } from "./select";

export type { ArchiveFinishedStatus } from "./archive-finished";

export interface UseArchiveFinishedSubagentsInput {
  serverId: string;
  parentAgentId: string;
  rows: readonly SubagentRow[];
}

export interface ArchiveFinishedSubagentsCapability extends ArchiveFinishedState {
  archiveFinished: ArchiveFinishedSubagents["archiveFinished"];
  /** The host's handshake is in, so it is known which archive Clear may use. */
  ready: boolean;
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
  const archiveFinished = useMemo<ArchiveFinishedSubagents>(
    () =>
      createArchiveFinishedSubagents([], {
        parentAgentId,
        getManagedSubagent: (address) => {
          const state = useSessionStore.getState();
          const agent = state.sessions[address.serverId]?.agents.get(address.agentId);
          if (!agent) return undefined;
          const parent = getParentAddressFromLabels(agent.labels, address.serverId);
          if (parent?.serverId !== serverId || parent.agentId !== parentAgentId) return undefined;
          return {
            ...agent,
            ...selectManagedWorkerFacts(state, agent),
            parentAgentId: parent.agentId,
          };
        },
        archiveManagedSubagent: async (address, { guarded }) => {
          const pending = { ...address, queryClient };
          setAgentArchiving({ ...pending, isArchiving: true });
          try {
            const result = await clearArchive({ ...address, guarded });
            if (!result) return false;
            applyArchivedAgentCloseResults({
              queryClient,
              serverId: address.serverId,
              results: [{ agentId: address.agentId, archivedAt: result.archivedAt }],
            });
          } finally {
            setAgentArchiving({ ...pending, isArchiving: false });
          }
        },
        dismissProviderSubagents: (ids) => {
          useProviderSubagentStore.getState().hideFromTrack(serverId, parentAgentId, ids);
        },
      }),
    [clearArchive, parentAgentId, queryClient, serverId],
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
  return { ...state, archiveFinished: archiveFinished.archiveFinished, ready };
}
