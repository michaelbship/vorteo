import { useSyncExternalStore } from "react";

export interface AttachedNodesSelection {
  attachedNodeIds: string[];
  primaryNodeId: string | null;
}

const EMPTY_SELECTION: AttachedNodesSelection = {
  attachedNodeIds: [],
  primaryNodeId: null,
};

const byHost = new Map<string, AttachedNodesSelection>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function getAttachedNodesSelection(
  serverId: string | null | undefined,
): AttachedNodesSelection {
  if (!serverId) return EMPTY_SELECTION;
  return byHost.get(serverId) ?? EMPTY_SELECTION;
}

export function toggleAttachedNode(serverId: string, nodeId: string): AttachedNodesSelection {
  const cur = getAttachedNodesSelection(serverId);
  const exists = cur.attachedNodeIds.includes(nodeId);
  const nextAttached = exists
    ? cur.attachedNodeIds.filter((id) => id !== nodeId)
    : [...cur.attachedNodeIds, nodeId];
  const nextPrimary = exists && cur.primaryNodeId === nodeId ? null : cur.primaryNodeId;
  const next: AttachedNodesSelection = {
    attachedNodeIds: nextAttached,
    primaryNodeId: nextPrimary,
  };
  byHost.set(serverId, next);
  notify();
  return next;
}

export function setPrimaryNode(serverId: string, nodeId: string | null): AttachedNodesSelection {
  const cur = getAttachedNodesSelection(serverId);
  const nextAttached =
    nodeId && !cur.attachedNodeIds.includes(nodeId)
      ? [...cur.attachedNodeIds, nodeId]
      : cur.attachedNodeIds;
  const next: AttachedNodesSelection = {
    attachedNodeIds: nextAttached,
    primaryNodeId: nodeId,
  };
  byHost.set(serverId, next);
  notify();
  return next;
}

export function clearAttachedNodes(serverId: string): void {
  byHost.delete(serverId);
  notify();
}

export function useAttachedNodesSelection(
  serverId: string | null | undefined,
): AttachedNodesSelection {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => getAttachedNodesSelection(serverId),
    () => EMPTY_SELECTION,
  );
}
