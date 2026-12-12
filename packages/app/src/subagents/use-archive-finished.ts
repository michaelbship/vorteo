import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  applyArchivedAgentCloseResults,
  setAgentArchiving,
  useArchiveAgent,
} from "@/hooks/use-archive-agent";
import { useSessionStore } from "@/stores/session-store";
import {
  createArchiveFinishedSubagents,
  type ArchiveFinishedState,
  type ArchiveFinishedSubagents,
} from "./archive-finished";
import { useProviderSubagentStore } from "./provider-store";
import type { SubagentRow } from "./select";

export type { ArchiveFinishedStatus } from "./archive-finished";

export interface UseArchiveFinishedSubagentsInput {
  serverId: string;
  parentAgentId: string;
  rows: readonly SubagentRow[];
}

export interface ArchiveFinishedSubagentsCapability extends ArchiveFinishedState {
  archiveFinished: ArchiveFinishedSubagents["archiveFinished"];
}

export function useArchiveFinishedSubagents({
  serverId,
  parentAgentId,
  rows,
}: UseArchiveFinishedSubagentsInput): ArchiveFinishedSubagentsCapability {
  const { archiveAgent } = useArchiveAgent();
  const queryClient = useQueryClient();
  const archiveFinished = useMemo<ArchiveFinishedSubagents>(
    () =>
      createArchiveFinishedSubagents([], {
        parentAgentId,
        getManagedSubagent: (address) => {
          const agent = useSessionStore
            .getState()
            .sessions[address.serverId]?.agents.get(address.agentId);
          if (!agent) return undefined;
          const parent = getParentAddressFromLabels(agent.labels, address.serverId);
          if (parent?.serverId !== serverId || parent.agentId !== parentAgentId) return undefined;
          return { ...agent, parentAgentId: parent.agentId };
        },
        archiveManagedSubagent: async (address) => {
          const client = useSessionStore.getState().sessions[address.serverId]?.client;
          if (!client) throw new Error("Worker server is unavailable.");
          const expectedParent = { serverId, agentId: parentAgentId };
          // COMPAT(guardedWorkerArchive): added in Unreleased after 26.12.1006. Remove when the
          // minimum supported daemon advertises the atomic guard. The legacy read is best effort.
          if (client.getLastServerInfoMessage()?.features?.guardedWorkerArchive !== true) {
            const agent = (await client.fetchAgent(address.agentId))?.agent;
            const parent = getParentAddressFromLabels(agent?.labels, address.serverId);
            if (
              agent?.status !== "idle" ||
              agent.activeTurn ||
              agent.archivedAt ||
              parent?.serverId !== serverId ||
              parent.agentId !== parentAgentId
            )
              return false;
            await archiveAgent(address);
            return;
          }
          const pending = { ...address, queryClient };
          setAgentArchiving({ ...pending, isArchiving: true });
          try {
            const result = await client.archiveFinishedWorker(address.agentId, expectedParent);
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
    [archiveAgent, parentAgentId, queryClient, serverId],
  );
  const state = useSyncExternalStore(
    archiveFinished.subscribe,
    archiveFinished.getState,
    archiveFinished.getState,
  );

  useEffect(() => {
    archiveFinished.setRows(rows);
  }, [archiveFinished, rows]);

  return { ...state, archiveFinished: archiveFinished.archiveFinished };
}
