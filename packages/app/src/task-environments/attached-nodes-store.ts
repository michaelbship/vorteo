import { useSyncExternalStore } from "react";

export interface AttachedNodesSelection {
  /** True when the Host is included for execution (default true). */
  includeHost: boolean;
  /** Registered node IDs cached from the Host (online and offline). */
  knownNodeIds: string[];
  /** Node IDs explicitly unchecked by the user for the next new thread. */
  excludedNodeIds: string[];
  /** Effective attached node IDs (all known nodes minus explicitly excluded nodes). */
  attachedNodeIds: string[];
  /** Active primary remote node ID, or null when Host is primary (or nothing is selected). */
  primaryNodeId: string | null;
  /** True once the user explicitly modified selection on this Host. */
  explicit: boolean;
}

interface HostDraftNodeState {
  includeHost: boolean;
  knownNodeIds: string[];
  excludedNodeIds: string[];
  /** Additional node IDs added via setPrimaryNode/toggleAttachedNode before knownNodeIds loaded. */
  explicitlyIncludedIds: string[];
  primaryNodeId: string | null;
  explicit: boolean;
}

const EMPTY_SELECTION: AttachedNodesSelection = {
  includeHost: true,
  knownNodeIds: [],
  excludedNodeIds: [],
  attachedNodeIds: [],
  primaryNodeId: null,
  explicit: false,
};

const rawByHost = new Map<string, HostDraftNodeState>();
const snapshotByHost = new Map<string, AttachedNodesSelection>();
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

function computeSnapshot(state: HostDraftNodeState): AttachedNodesSelection {
  const excludedSet = new Set(state.excludedNodeIds);
  const attachedNodeIds: string[] = [];
  const seen = new Set<string>();
  for (const id of state.knownNodeIds) {
    if (!excludedSet.has(id) && !seen.has(id)) {
      seen.add(id);
      attachedNodeIds.push(id);
    }
  }
  for (const id of state.explicitlyIncludedIds) {
    if (!excludedSet.has(id) && !seen.has(id)) {
      seen.add(id);
      attachedNodeIds.push(id);
    }
  }

  let primaryNodeId =
    state.primaryNodeId && attachedNodeIds.includes(state.primaryNodeId)
      ? state.primaryNodeId
      : null;
  if (!state.includeHost && !primaryNodeId && attachedNodeIds.length > 0) {
    primaryNodeId = attachedNodeIds[0] ?? null;
  }

  return {
    includeHost: state.includeHost,
    knownNodeIds: state.knownNodeIds,
    excludedNodeIds: state.excludedNodeIds,
    attachedNodeIds,
    primaryNodeId,
    explicit: state.explicit,
  };
}

function defaultRawState(): HostDraftNodeState {
  return {
    includeHost: true,
    knownNodeIds: [],
    excludedNodeIds: [],
    explicitlyIncludedIds: [],
    primaryNodeId: null,
    explicit: false,
  };
}

function writeState(serverId: string, state: HostDraftNodeState): AttachedNodesSelection {
  const isPureDefault =
    state.includeHost &&
    state.knownNodeIds.length === 0 &&
    state.excludedNodeIds.length === 0 &&
    state.explicitlyIncludedIds.length === 0 &&
    state.primaryNodeId === null &&
    !state.explicit;
  if (isPureDefault) {
    rawByHost.delete(serverId);
    snapshotByHost.delete(serverId);
    notify();
    return EMPTY_SELECTION;
  }
  rawByHost.set(serverId, state);
  const snap = computeSnapshot(state);
  snapshotByHost.set(serverId, snap);
  notify();
  return snap;
}

export function getAttachedNodesSelection(
  serverId: string | null | undefined,
): AttachedNodesSelection {
  if (!serverId) return EMPTY_SELECTION;
  return snapshotByHost.get(serverId) ?? EMPTY_SELECTION;
}

/**
 * Updates the list of registered nodes known for this Host (online and offline).
 * Newly seen nodes default to selected unless explicitly excluded by the user.
 */
export function setKnownNodes(
  serverId: string,
  nodeIds: readonly string[],
): AttachedNodesSelection {
  const cur = rawByHost.get(serverId) ?? defaultRawState();
  const deduped = Array.from(new Set(nodeIds.filter(Boolean)));
  const sameKnown =
    deduped.length === cur.knownNodeIds.length &&
    deduped.every((id, idx) => cur.knownNodeIds[idx] === id);
  if (sameKnown) {
    return getAttachedNodesSelection(serverId);
  }
  const knownSet = new Set(deduped);
  const nextExcluded = cur.excludedNodeIds.filter((id) => knownSet.has(id));
  const nextExplicitIncluded = cur.explicitlyIncludedIds.filter((id) => !knownSet.has(id));
  const nextPrimary =
    cur.primaryNodeId && knownSet.has(cur.primaryNodeId) ? cur.primaryNodeId : null;
  return writeState(serverId, {
    ...cur,
    knownNodeIds: deduped,
    excludedNodeIds: nextExcluded,
    explicitlyIncludedIds: nextExplicitIncluded,
    primaryNodeId: nextPrimary,
  });
}

export function toggleHostExecution(serverId: string): AttachedNodesSelection {
  const cur = rawByHost.get(serverId) ?? defaultRawState();
  const snap = getAttachedNodesSelection(serverId);
  const nextIncludeHost = !cur.includeHost;
  const nextPrimary = nextIncludeHost
    ? (cur.primaryNodeId ?? null)
    : (cur.primaryNodeId ?? snap.attachedNodeIds[0] ?? null);
  return writeState(serverId, {
    ...cur,
    includeHost: nextIncludeHost,
    primaryNodeId: nextPrimary,
    explicit: true,
  });
}

export function setHostExecution(serverId: string, includeHost: boolean): AttachedNodesSelection {
  const cur = rawByHost.get(serverId) ?? defaultRawState();
  if (cur.includeHost === includeHost) return getAttachedNodesSelection(serverId);
  const snap = getAttachedNodesSelection(serverId);
  const nextPrimary = includeHost
    ? (cur.primaryNodeId ?? null)
    : (cur.primaryNodeId ?? snap.attachedNodeIds[0] ?? null);
  return writeState(serverId, {
    ...cur,
    includeHost,
    primaryNodeId: nextPrimary,
    explicit: true,
  });
}

export function setHostAsPrimary(serverId: string): AttachedNodesSelection {
  const cur = rawByHost.get(serverId) ?? defaultRawState();
  return writeState(serverId, {
    ...cur,
    includeHost: true,
    primaryNodeId: null,
    explicit: true,
  });
}

export function toggleAttachedNode(serverId: string, nodeId: string): AttachedNodesSelection {
  const cur = rawByHost.get(serverId) ?? defaultRawState();
  const snap = getAttachedNodesSelection(serverId);
  const isCurrentlyAttached = snap.attachedNodeIds.includes(nodeId);
  const isKnown = cur.knownNodeIds.includes(nodeId);

  let nextExcluded = cur.excludedNodeIds;
  let nextExplicitIncluded = cur.explicitlyIncludedIds;
  let nextPrimary = cur.primaryNodeId;

  if (isCurrentlyAttached) {
    if (isKnown) {
      nextExcluded = cur.excludedNodeIds.includes(nodeId)
        ? cur.excludedNodeIds
        : [...cur.excludedNodeIds, nodeId];
    }
    nextExplicitIncluded = cur.explicitlyIncludedIds.filter((id) => id !== nodeId);
    if (nextPrimary === nodeId) {
      nextPrimary = null;
    }
  } else {
    nextExcluded = cur.excludedNodeIds.filter((id) => id !== nodeId);
    if (!isKnown && !cur.explicitlyIncludedIds.includes(nodeId)) {
      nextExplicitIncluded = [...cur.explicitlyIncludedIds, nodeId];
    }
  }

  return writeState(serverId, {
    ...cur,
    excludedNodeIds: nextExcluded,
    explicitlyIncludedIds: nextExplicitIncluded,
    primaryNodeId: nextPrimary,
    explicit: true,
  });
}

export function setPrimaryNode(serverId: string, nodeId: string | null): AttachedNodesSelection {
  const cur = rawByHost.get(serverId) ?? defaultRawState();
  if (nodeId === null) {
    return writeState(serverId, {
      ...cur,
      includeHost: true,
      primaryNodeId: null,
      explicit: true,
    });
  }
  const isKnown = cur.knownNodeIds.includes(nodeId);
  const nextExcluded = cur.excludedNodeIds.filter((id) => id !== nodeId);
  const nextExplicitIncluded =
    !isKnown && !cur.explicitlyIncludedIds.includes(nodeId)
      ? [...cur.explicitlyIncludedIds, nodeId]
      : cur.explicitlyIncludedIds;
  return writeState(serverId, {
    ...cur,
    excludedNodeIds: nextExcluded,
    explicitlyIncludedIds: nextExplicitIncluded,
    primaryNodeId: nodeId,
    explicit: true,
  });
}

export function removeAttachedNode(serverId: string, nodeId: string): AttachedNodesSelection {
  const cur = rawByHost.get(serverId);
  if (!cur) return EMPTY_SELECTION;
  const nextKnown = cur.knownNodeIds.filter((id) => id !== nodeId);
  const nextExcluded = cur.excludedNodeIds.filter((id) => id !== nodeId);
  const nextExplicitIncluded = cur.explicitlyIncludedIds.filter((id) => id !== nodeId);
  const nextPrimary = cur.primaryNodeId === nodeId ? null : cur.primaryNodeId;
  return writeState(serverId, {
    ...cur,
    knownNodeIds: nextKnown,
    excludedNodeIds: nextExcluded,
    explicitlyIncludedIds: nextExplicitIncluded,
    primaryNodeId: nextPrimary,
  });
}

export function pruneAttachedNodes(
  serverId: string,
  validNodeIds: readonly string[],
): AttachedNodesSelection {
  const cur = rawByHost.get(serverId);
  if (!cur) return EMPTY_SELECTION;
  const validSet = new Set(validNodeIds);
  const nextKnown = cur.knownNodeIds.filter((id) => validSet.has(id));
  const nextExcluded = cur.excludedNodeIds.filter((id) => validSet.has(id));
  const nextExplicitIncluded = cur.explicitlyIncludedIds.filter((id) => validSet.has(id));
  const nextPrimary =
    cur.primaryNodeId && validSet.has(cur.primaryNodeId) ? cur.primaryNodeId : null;
  if (
    nextKnown.length === cur.knownNodeIds.length &&
    nextExcluded.length === cur.excludedNodeIds.length &&
    nextExplicitIncluded.length === cur.explicitlyIncludedIds.length &&
    nextPrimary === cur.primaryNodeId
  ) {
    return getAttachedNodesSelection(serverId);
  }
  return writeState(serverId, {
    ...cur,
    knownNodeIds: nextKnown,
    excludedNodeIds: nextExcluded,
    explicitlyIncludedIds: nextExplicitIncluded,
    primaryNodeId: nextPrimary,
  });
}

/**
 * Resets user overrides for the next draft thread while preserving knownNodeIds
 * so subsequent new workspaces still default to all registered nodes.
 */
export function clearAttachedNodes(serverId: string): void {
  const cur = rawByHost.get(serverId);
  if (!cur) return;
  if (cur.knownNodeIds.length === 0) {
    rawByHost.delete(serverId);
    snapshotByHost.delete(serverId);
    notify();
    return;
  }
  writeState(serverId, {
    includeHost: true,
    knownNodeIds: cur.knownNodeIds,
    excludedNodeIds: [],
    explicitlyIncludedIds: [],
    primaryNodeId: null,
    explicit: false,
  });
}

/** Fully wipes a Host's cached state (for tests). */
export function resetAttachedNodesStore(serverId: string): void {
  if (!rawByHost.has(serverId) && !snapshotByHost.has(serverId)) return;
  rawByHost.delete(serverId);
  snapshotByHost.delete(serverId);
  notify();
}

export interface DraftNodeCapabilities {
  supportsExecutionNodes?: boolean;
  supportsLiveAttach?: boolean;
}

/**
 * Resolves the wire fields for `createAgent` from the draft store.
 *
 * Capability-gated:
 * - Against a daemon advertising `executionNodesLiveAttach`, sends the visible app picker's
 *   default-all list (or explicit `[]` when the owner unchecked every node), plus `primaryNodeId`
 *   and advisory `hostExcluded`. Per owner decision, `clearAttachedNodes` resets overrides after
 *   each create so each new thread in the app picker starts with all nodes visibly checked.
 * - Against an older daemon advertising only `executionNodes`, sends `attachedNodeIds` only when
 *   the owner explicitly picked non-empty nodes (never silently sending default-all or `hostExcluded`).
 * - Against a daemon without execution-node support, returns `{}`.
 */
export function resolveDraftNodeCreationPayload(
  serverId: string | null | undefined,
  capabilities: DraftNodeCapabilities = {
    supportsExecutionNodes: true,
    supportsLiveAttach: true,
  },
): {
  attachedNodeIds?: string[];
  primaryNodeId?: string;
  hostExcluded?: boolean;
} {
  const supportsExecutionNodes = capabilities.supportsExecutionNodes === true;
  const supportsLiveAttach = capabilities.supportsLiveAttach === true;
  if (!supportsExecutionNodes && !supportsLiveAttach) {
    return {};
  }
  const selection = getAttachedNodesSelection(serverId);
  if (!supportsLiveAttach) {
    if (!selection.explicit || selection.attachedNodeIds.length === 0) {
      return {};
    }
    return {
      attachedNodeIds: [...selection.attachedNodeIds],
      ...(selection.primaryNodeId ? { primaryNodeId: selection.primaryNodeId } : {}),
    };
  }
  const sendAttached = selection.explicit || selection.attachedNodeIds.length > 0;
  return {
    ...(sendAttached ? { attachedNodeIds: [...selection.attachedNodeIds] } : {}),
    ...(selection.primaryNodeId ? { primaryNodeId: selection.primaryNodeId } : {}),
    ...(!selection.includeHost ? { hostExcluded: true } : {}),
  };
}

/**
 * Replaces any previously attached node fields on an outgoing draft agent payload with the
 * latest selection, ensuring stale `attachedNodeIds`, `primaryNodeId`, or `hostExcluded`
 * values are stripped when the final selection becomes empty or changes during preparation.
 */
export function replaceDraftAttachedNodeOptions<
  T extends {
    attachedNodeIds?: string[];
    primaryNodeId?: string | null;
    hostExcluded?: boolean;
  },
>(payload: T, serverId: string | null | undefined, capabilities?: DraftNodeCapabilities): T {
  const {
    attachedNodeIds: _attachedNodeIds,
    primaryNodeId: _primaryNodeId,
    hostExcluded: _hostExcluded,
    ...withoutStaleNodes
  } = payload;
  return {
    ...withoutStaleNodes,
    ...resolveDraftNodeCreationPayload(serverId, capabilities),
  } as T;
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
