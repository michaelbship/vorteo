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

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function writeSelection(
  serverId: string,
  attachedNodeIds: string[],
  primaryNodeId: string | null,
): AttachedNodesSelection {
  if (attachedNodeIds.length === 0 && primaryNodeId === null) {
    byHost.delete(serverId);
    notify();
    return EMPTY_SELECTION;
  }
  const next: AttachedNodesSelection = {
    attachedNodeIds,
    primaryNodeId,
  };
  byHost.set(serverId, next);
  notify();
  return next;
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
  return writeSelection(serverId, nextAttached, nextPrimary);
}

export function setPrimaryNode(serverId: string, nodeId: string | null): AttachedNodesSelection {
  const cur = getAttachedNodesSelection(serverId);
  const nextAttached =
    nodeId && !cur.attachedNodeIds.includes(nodeId)
      ? [...cur.attachedNodeIds, nodeId]
      : cur.attachedNodeIds;
  return writeSelection(serverId, nextAttached, nodeId);
}

export function removeAttachedNode(serverId: string, nodeId: string): AttachedNodesSelection {
  const cur = getAttachedNodesSelection(serverId);
  if (!cur.attachedNodeIds.includes(nodeId) && cur.primaryNodeId !== nodeId) {
    return cur;
  }
  const nextAttached = cur.attachedNodeIds.filter((id) => id !== nodeId);
  const nextPrimary = cur.primaryNodeId === nodeId ? null : cur.primaryNodeId;
  return writeSelection(serverId, nextAttached, nextPrimary);
}

export function pruneAttachedNodes(
  serverId: string,
  validNodeIds: readonly string[],
): AttachedNodesSelection {
  const cur = getAttachedNodesSelection(serverId);
  if (cur.attachedNodeIds.length === 0 && cur.primaryNodeId === null) {
    return cur;
  }
  const validSet = new Set(validNodeIds);
  const nextAttached = cur.attachedNodeIds.filter((id) => validSet.has(id));
  const nextPrimary =
    cur.primaryNodeId && validSet.has(cur.primaryNodeId) ? cur.primaryNodeId : null;
  if (nextAttached.length === cur.attachedNodeIds.length && nextPrimary === cur.primaryNodeId) {
    return cur;
  }
  return writeSelection(serverId, nextAttached, nextPrimary);
}

export function clearAttachedNodes(serverId: string): void {
  if (!byHost.has(serverId)) return;
  byHost.delete(serverId);
  notify();
}

export function useAttachedNodesSelection(
  serverId: string | null | undefined,
): AttachedNodesSelection {
  return useSyncExternalStore(
    subscribe,
    () => getAttachedNodesSelection(serverId),
    () => EMPTY_SELECTION,
  );
}
