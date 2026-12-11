import { useEffect, useRef } from "react";
import { queuedMessagesExplanation } from "@/components/sidebar/explanations";
import { useFetchQueries } from "@/data/query";
import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";

import { SidebarCountBadge } from "@/components/sidebar/sidebar-count-badge";
import { messageQueueKey, readSharedQueue, watchSharedQueue } from "./runtime";

const ignoreSubscriptionError = () => {};
const NO_AGENTS: readonly string[] = [];

/**
 * Watches exactly these queues. A task joining or leaving the row changes only its own watch, so
 * the others, whose subscriptions may still be in flight, are not released and sent again.
 */
function useWatchedQueues(serverId: string, agentIds: readonly string[]): void {
  const watches = useRef(new Map<string, () => void>());
  useEffect(() => {
    const held = watches.current;
    const wanted = new Set(agentIds.map((agentId) => `${serverId}\0${agentId}`));
    for (const [key, release] of held) {
      if (wanted.has(key)) continue;
      held.delete(key);
      release();
    }
    for (const agentId of agentIds) {
      const key = `${serverId}\0${agentId}`;
      if (!held.has(key))
        held.set(key, watchSharedQueue(serverId, agentId, ignoreSubscriptionError));
    }
  }, [agentIds, serverId]);
  useEffect(() => {
    const held = watches.current;
    return () => {
      for (const release of held.values()) release();
      held.clear();
    };
  }, []);
}

/** `shown` false leaves the row's queues unwatched until it turns true; see the sidebar row. */
export function useWorkspaceQueueCount(
  serverId: string,
  workspaceId: string,
  shown = true,
): number {
  const connected = useHostRuntimeIsConnected(serverId);
  const agentIds = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      if (!session?.serverInfo?.features?.durableMessageQueue) return [];
      return [...session.agents.values()]
        .filter((agent) => agent.workspaceId === workspaceId && !agent.archivedAt)
        .map((agent) => agent.id)
        .sort();
    }),
  );
  // Observe every task in the row, including tasks that have never been opened
  // on this device. Runtime subscriptions are shared with open task cards.
  useWatchedQueues(serverId, connected && shown ? agentIds : NO_AGENTS);
  const queues = useFetchQueries(
    agentIds.map((agentId) => ({
      dataShape: "value",
      queryKey: messageQueueKey(serverId, agentId),
      queryFn: () => readSharedQueue(serverId, agentId),
      // The subscription's reply carries the snapshot and pushed changes keep it current, so the
      // row never reads the queue separately.
      enabled: false,
      staleTimeMs: 30_000,
    })),
  );
  return queues.reduce((total, queue) => total + (queue.data?.items.length ?? 0), 0);
}

export function WorkspaceQueueCount({
  serverId,
  workspaceId,
  shown,
}: {
  serverId: string;
  workspaceId: string;
  shown: boolean;
}) {
  const count = useWorkspaceQueueCount(serverId, workspaceId, shown);
  if (!count) return null;
  return (
    <SidebarCountBadge
      label={`Q${count}`}
      accessibilityLabel={`${count} queued messages`}
      hint={queuedMessagesExplanation(count)}
      testID={`workspace-queue-count-${serverId}-${workspaceId}`}
    />
  );
}
