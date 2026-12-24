import {
  normalizeProfileNodeAccess,
  resolveProfileNodeAccess,
  type ProfileNodeAccess,
} from "@getpaseo/protocol/agent-profile";
import type { NodeExecutionProfile, NodeStatus, NodeSummary } from "@getpaseo/protocol/nodes";

export const MAIN_HOST_NODE_CARD_ID = "main-host";

export interface NodeAccessCardItem {
  kind: "main-host" | "linked";
  id: string;
  label: string;
  online: boolean;
  statusLabel: string;
  tierLabel: string;
  selected: boolean;
  isPrimary: boolean;
  canMakePrimary: boolean;
  missing: boolean;
}

export function nodeAccessTierLabel(profile: NodeExecutionProfile): string {
  switch (profile) {
    case "full-user":
      return "Full access";
    case "scoped-user":
      return "Workspace only";
    case "multi-tenant-system":
      return "Scoped tenant";
  }
}

export function nodeStatusLabel(status: NodeStatus): string {
  switch (status) {
    case "online":
      return "Online";
    case "offline":
      return "Offline";
    case "connecting":
      return "Connecting";
    case "revoked":
      return "Revoked";
    case "error":
      return "Error";
  }
}

export function setNodeAccessMode(
  current: ProfileNodeAccess | undefined,
  mode: "none" | "selected",
): ProfileNodeAccess {
  if (mode === "none") return { mode: "none" };
  const resolved = resolveProfileNodeAccess(current);
  if (resolved.mode === "selected") {
    return (
      normalizeProfileNodeAccess({
        mode: "selected",
        includeMainHost: resolved.includeMainHost,
        ...(resolved.nodeIds.length > 0 ? { nodeIds: resolved.nodeIds } : {}),
        ...(resolved.primaryNodeId ? { primaryNodeId: resolved.primaryNodeId } : {}),
      }) ?? { mode: "selected", includeMainHost: true }
    );
  }
  return { mode: "selected", includeMainHost: true };
}

export function toggleMainHost(current: ProfileNodeAccess | undefined): ProfileNodeAccess {
  const resolved = resolveProfileNodeAccess(current);
  if (resolved.mode === "none") {
    return { mode: "selected", includeMainHost: true };
  }
  const nextInclude = !resolved.includeMainHost;
  if (!nextInclude && resolved.nodeIds.length === 0) {
    return { mode: "none" };
  }
  const nextPrimary = !nextInclude
    ? (resolved.primaryNodeId ?? resolved.nodeIds[0])
    : resolved.primaryNodeId;
  return (
    normalizeProfileNodeAccess({
      mode: "selected",
      includeMainHost: nextInclude,
      ...(resolved.nodeIds.length > 0 ? { nodeIds: resolved.nodeIds } : {}),
      ...(nextPrimary ? { primaryNodeId: nextPrimary } : {}),
    }) ?? { mode: "none" }
  );
}

export function toggleLinkedNode(
  current: ProfileNodeAccess | undefined,
  nodeId: string,
): ProfileNodeAccess {
  const trimmed = nodeId.trim();
  if (!trimmed) {
    return (
      normalizeProfileNodeAccess(current) ?? {
        mode: "selected",
        includeMainHost: true,
      }
    );
  }
  const resolved = resolveProfileNodeAccess(current);
  if (resolved.mode === "none") {
    return {
      mode: "selected",
      includeMainHost: false,
      nodeIds: [trimmed],
      primaryNodeId: trimmed,
    };
  }
  const exists = resolved.nodeIds.includes(trimmed);
  const nextIds = exists
    ? resolved.nodeIds.filter((id) => id !== trimmed)
    : [...resolved.nodeIds, trimmed];
  if (!resolved.includeMainHost && nextIds.length === 0) {
    return { mode: "none" };
  }
  let nextPrimary = resolved.primaryNodeId;
  if (exists && nextPrimary === trimmed) {
    nextPrimary = resolved.includeMainHost ? undefined : nextIds[0];
  } else if (!exists && !resolved.includeMainHost && !nextPrimary) {
    nextPrimary = trimmed;
  }
  return (
    normalizeProfileNodeAccess({
      mode: "selected",
      includeMainHost: resolved.includeMainHost,
      ...(nextIds.length > 0 ? { nodeIds: nextIds } : {}),
      ...(nextPrimary ? { primaryNodeId: nextPrimary } : {}),
    }) ?? { mode: "none" }
  );
}

export function makeMainHostPrimary(current: ProfileNodeAccess | undefined): ProfileNodeAccess {
  const resolved = resolveProfileNodeAccess(current);
  if (resolved.mode === "none") {
    return { mode: "selected", includeMainHost: true };
  }
  return (
    normalizeProfileNodeAccess({
      mode: "selected",
      includeMainHost: true,
      ...(resolved.nodeIds.length > 0 ? { nodeIds: resolved.nodeIds } : {}),
    }) ?? { mode: "selected", includeMainHost: true }
  );
}

export function makeLinkedNodePrimary(
  current: ProfileNodeAccess | undefined,
  nodeId: string,
): ProfileNodeAccess {
  const trimmed = nodeId.trim();
  const resolved = resolveProfileNodeAccess(current);
  if (!trimmed) {
    return normalizeProfileNodeAccess(current) ?? { mode: "selected", includeMainHost: true };
  }
  if (resolved.mode === "none") {
    return {
      mode: "selected",
      includeMainHost: false,
      nodeIds: [trimmed],
      primaryNodeId: trimmed,
    };
  }
  const nextIds = resolved.nodeIds.includes(trimmed)
    ? resolved.nodeIds
    : [...resolved.nodeIds, trimmed];
  return (
    normalizeProfileNodeAccess({
      mode: "selected",
      includeMainHost: resolved.includeMainHost,
      nodeIds: nextIds,
      primaryNodeId: trimmed,
    }) ?? { mode: "selected", includeMainHost: true }
  );
}

export function buildNodeAccessCards(input: {
  nodeAccess: ProfileNodeAccess | undefined;
  nodes: readonly NodeSummary[];
  mainHostLabel?: string;
}): NodeAccessCardItem[] {
  const resolved = resolveProfileNodeAccess(input.nodeAccess);
  const selectedIds = new Set(resolved.mode === "selected" ? resolved.nodeIds : []);
  const includeMainHost = resolved.mode === "selected" ? resolved.includeMainHost : false;
  const primaryNodeId = resolved.mode === "selected" ? resolved.primaryNodeId : undefined;
  const totalSelected = (includeMainHost ? 1 : 0) + selectedIds.size;
  const mainHostIsPrimary = includeMainHost && !primaryNodeId;

  const cards: NodeAccessCardItem[] = [
    {
      kind: "main-host",
      id: MAIN_HOST_NODE_CARD_ID,
      label: input.mainHostLabel?.trim() || "Home",
      online: true,
      statusLabel: "Online",
      tierLabel: "Full access",
      selected: includeMainHost,
      isPrimary: mainHostIsPrimary,
      canMakePrimary: includeMainHost && !mainHostIsPrimary && totalSelected > 1,
      missing: false,
    },
  ];

  const seenIds = new Set<string>();
  for (const node of input.nodes) {
    seenIds.add(node.nodeId);
    const selected = selectedIds.has(node.nodeId);
    const isPrimary = selected && primaryNodeId === node.nodeId;
    cards.push({
      kind: "linked",
      id: node.nodeId,
      label: node.label,
      online: node.status === "online",
      statusLabel: nodeStatusLabel(node.status),
      tierLabel: nodeAccessTierLabel(node.profile),
      selected,
      isPrimary,
      canMakePrimary: selected && !isPrimary && totalSelected > 1,
      missing: false,
    });
  }

  for (const savedId of selectedIds) {
    if (seenIds.has(savedId)) continue;
    const isPrimary = primaryNodeId === savedId;
    cards.push({
      kind: "linked",
      id: savedId,
      label: savedId,
      online: false,
      statusLabel: "Unavailable",
      tierLabel: "Saved node",
      selected: true,
      isPrimary,
      canMakePrimary: !isPrimary && totalSelected > 1,
      missing: true,
    });
  }

  return cards;
}

export function describeProfileNodeAccess(
  nodeAccess: ProfileNodeAccess | undefined,
  nodes: readonly NodeSummary[] = [],
): string {
  const resolved = resolveProfileNodeAccess(nodeAccess);
  if (resolved.mode === "none") return "None (Chat only)";
  const count = (resolved.includeMainHost ? 1 : 0) + resolved.nodeIds.length;
  if (count === 1 && resolved.includeMainHost) return "Home";
  if (count === 1) {
    const onlyId = resolved.nodeIds[0]!;
    return nodes.find((node) => node.nodeId === onlyId)?.label ?? onlyId;
  }
  return `${count} nodes`;
}

/**
 * The cards in the order the field draws them: the selected ones first, the primary at the top
 * and the rest in their saved order, then the ones not selected. Home has no saved position, so
 * when it is not the primary it follows the linked nodes.
 */
export function orderNodeAccessCards(
  cards: readonly NodeAccessCardItem[],
  nodeAccess: ProfileNodeAccess | undefined,
): { selected: NodeAccessCardItem[]; rest: NodeAccessCardItem[] } {
  const resolved = resolveProfileNodeAccess(nodeAccess);
  const saved = resolved.mode === "selected" ? resolved.nodeIds : [];
  const rank = (card: NodeAccessCardItem) => {
    if (card.isPrimary) return -1;
    if (card.kind === "main-host") return saved.length;
    return saved.indexOf(card.id);
  };
  const selected = cards.filter((card) => card.selected).sort((a, b) => rank(a) - rank(b));
  return { selected, rest: cards.filter((card) => !card.selected) };
}

/** Saves a dragged order of the selected cards. The first one becomes the primary. */
export function reorderSelectedNodes(
  current: ProfileNodeAccess | undefined,
  orderedCardIds: readonly string[],
): ProfileNodeAccess {
  const resolved = resolveProfileNodeAccess(current);
  if (resolved.mode === "none") return { mode: "none" };
  const known = new Set(resolved.nodeIds);
  const nodeIds = orderedCardIds.filter((id) => known.has(id));
  for (const id of resolved.nodeIds) if (!nodeIds.includes(id)) nodeIds.push(id);
  const first = orderedCardIds[0];
  const homeFirst = resolved.includeMainHost && first === MAIN_HOST_NODE_CARD_ID;
  const primaryNodeId = homeFirst ? undefined : (nodeIds.find((id) => id === first) ?? nodeIds[0]);
  return (
    normalizeProfileNodeAccess({
      mode: "selected",
      includeMainHost: resolved.includeMainHost,
      ...(nodeIds.length > 0 ? { nodeIds } : {}),
      ...(primaryNodeId ? { primaryNodeId } : {}),
    }) ?? { mode: "selected", includeMainHost: true }
  );
}
