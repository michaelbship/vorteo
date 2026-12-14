import type { TurnTiming } from "@/timeline/turn-time";
import type { StreamItem } from "@/types/stream";
import { getAssistantMessageSpacing, getGapBetweenStreamItems } from "./spacing";
import type { StreamFrameChildOrder, StreamStrategy } from "./strategy";
import {
  continuesResponse,
  continuesTurn,
  isAssistantErrorNotice,
  isResponseBoundary,
} from "./turn-membership";

export type StreamToolSequence = "single" | "first" | "middle" | "last" | "none";

export interface TurnFooterHost {
  itemId: string;
  items: StreamItem[];
  timing?: TurnTiming;
  startIndex: number;
}

export interface StreamLayoutItem {
  item: StreamItem;
  aboveItem: StreamItem | null;
  belowItem: StreamItem | null;
  gapBelow: number;
  assistantSpacing: "default" | "compactTop" | "compactBottom" | "compactBoth";
  completedFooter: TurnFooterHost | null;
  toolSequence: StreamToolSequence;
  isFirstInUserGroup: boolean;
  isLastInUserGroup: boolean;
  isLastInToolSequence: boolean;
  frameOrder: StreamFrameChildOrder;
  phase: "streaming" | "complete";
}

export interface StreamLayout {
  history: StreamLayoutItem[];
  liveHead: StreamLayoutItem[];
  auxiliaryTurnFooter: TurnFooterHost | null;
}

export interface StreamLayoutInput {
  strategy: StreamStrategy;
  isTurnActive: boolean;
  history: StreamItem[];
  liveHead: StreamItem[];
  timingByItemId: Map<string, TurnTiming>;
}

interface LayoutSegmentInput {
  strategy: StreamStrategy;
  items: StreamItem[];
  timingByItemId: Map<string, TurnTiming>;
  auxiliaryTurnFooter: TurnFooterHost | null;
  hasAuxiliaryFooter: boolean;
  frameOrder: StreamFrameChildOrder;
  boundaryIndex: number | null;
  boundaryAboveItem: StreamItem | null;
  boundaryBelowItem: StreamItem | null;
  boundaryBelowResponseItem: StreamItem | null;
  isTurnActive: boolean;
  boundaryAboveItems: StreamItem[] | null;
  boundaryAboveIndex: number | null;
  phase: "streaming" | "complete";
}

interface TurnFooterSource {
  item: StreamItem;
  items: StreamItem[];
  index: number;
}

function createTurnFooterHost(input: {
  item: StreamItem;
  items: StreamItem[];
  index: number;
  timingByItemId: Map<string, TurnTiming>;
}): TurnFooterHost {
  return {
    itemId: input.item.id,
    items: input.items,
    timing: input.timingByItemId.get(input.item.id),
    startIndex: input.index,
  };
}

/**
 * Finds the nearest non-error item above `startIndex`, crossing the history/liveHead
 * boundary when needed. An error notice directly after a user prompt is a failed turn's
 * sole output rather than an out-of-band notice appended to an existing reply.
 */
function findPreviousNonErrorItem(input: {
  strategy: StreamStrategy;
  items: StreamItem[];
  startIndex: number;
  boundaryAboveItems?: StreamItem[] | null;
  boundaryAboveIndex?: number | null;
}): StreamItem | null {
  let items = input.items;
  let index = input.strategy.getNeighborIndex(input.startIndex, "above");
  let canCrossBoundary = true;

  while (true) {
    for (
      ;
      index >= 0 && index < items.length;
      index = input.strategy.getNeighborIndex(index, "above")
    ) {
      const item = items[index];
      if (!item) return null;
      if (isAssistantErrorNotice(item)) continue;
      return item;
    }

    if (
      !canCrossBoundary ||
      !input.boundaryAboveItems ||
      input.boundaryAboveIndex === null ||
      input.boundaryAboveIndex === undefined
    ) {
      return null;
    }

    items = input.boundaryAboveItems;
    index = input.boundaryAboveIndex;
    canCrossBoundary = false;
  }
}

function findTurnFooterSource(input: {
  strategy: StreamStrategy;
  items: StreamItem[];
  startIndex: number;
  boundaryAboveItems?: StreamItem[] | null;
  boundaryAboveIndex?: number | null;
}): TurnFooterSource | null {
  const last = input.items[input.startIndex];
  if (!last) return null;
  if (isAssistantErrorNotice(last)) {
    const previous = findPreviousNonErrorItem(input);
    return previous?.kind === "user_message"
      ? { item: last, items: input.items, index: input.startIndex }
      : null;
  }
  const toolFallback: TurnFooterSource | null =
    last.kind === "tool_call" ? { item: last, items: input.items, index: input.startIndex } : null;
  let items = input.items;
  let index = input.startIndex;
  let canCrossBoundary = true;
  let laterItem: StreamItem | null = null;

  while (true) {
    for (
      ;
      index >= 0 && index < items.length;
      index = input.strategy.getNeighborIndex(index, "above")
    ) {
      const item = items[index];
      if (!item) return toolFallback;
      if (isAssistantErrorNotice(item)) continue;
      if (laterItem && !continuesResponse(item, laterItem)) return toolFallback;
      if (item.kind === "assistant_message") {
        return { item, items, index };
      }
      laterItem = item;
    }

    if (
      !canCrossBoundary ||
      !input.boundaryAboveItems ||
      input.boundaryAboveIndex === null ||
      input.boundaryAboveIndex === undefined
    ) {
      return toolFallback;
    }

    items = input.boundaryAboveItems;
    index = input.boundaryAboveIndex;
    canCrossBoundary = false;
  }
}

function resolveAuxiliaryTurnFooter(input: StreamLayoutInput): TurnFooterHost | null {
  if (input.isTurnActive) {
    return null;
  }

  const footerItems = input.liveHead.length > 0 ? input.liveHead : input.history;
  const latestIndex = input.strategy.getLatestItemIndex(footerItems);
  if (latestIndex === null) {
    return null;
  }

  const source = findTurnFooterSource({
    strategy: input.strategy,
    items: footerItems,
    startIndex: latestIndex,
    boundaryAboveItems: input.liveHead.length > 0 ? input.history : null,
    boundaryAboveIndex:
      input.liveHead.length > 0 ? input.strategy.getHistoryLiveBoundaryIndex(input.history) : null,
  });
  if (!source) {
    return null;
  }

  return createTurnFooterHost({
    item: source.item,
    items: source.items,
    index: source.index,
    timingByItemId: input.timingByItemId,
  });
}

function findResponseItem(
  strategy: StreamStrategy,
  items: StreamItem[],
  startIndex: number,
): StreamItem | null {
  for (
    let index = startIndex;
    index >= 0 && index < items.length;
    index = strategy.getNeighborIndex(index, "below")
  ) {
    const item = items[index];
    if (!isAssistantErrorNotice(item)) return item;
  }
  return null;
}

function resolveCompletedFooter(input: {
  strategy: StreamStrategy;
  items: StreamItem[];
  index: number;
  item: StreamItem;
  belowItem: StreamItem | null;
  responseBelowItem: StreamItem | null;
  isTurnActive: boolean;
  timingByItemId: Map<string, TurnTiming>;
  auxiliaryTurnFooter: TurnFooterHost | null;
  boundaryAboveItems: StreamItem[] | null;
  boundaryAboveIndex: number | null;
}): TurnFooterHost | null {
  const { item, belowItem, responseBelowItem } = input;
  if (item.kind === "user_message") return null;
  if (isAssistantErrorNotice(item)) {
    if (!belowItem || isAssistantErrorNotice(belowItem)) return null;
    const source = findTurnFooterSource({
      strategy: input.strategy,
      items: input.items,
      startIndex: input.index,
      boundaryAboveItems: input.boundaryAboveItems,
      boundaryAboveIndex: input.boundaryAboveIndex,
    });
    if (!source || input.auxiliaryTurnFooter?.itemId === source.item.id) return null;
    return createTurnFooterHost({
      item: source.item,
      items: source.items,
      index: source.index,
      timingByItemId: input.timingByItemId,
    });
  }
  if (!isResponseBoundary(item, responseBelowItem ?? belowItem)) return null;

  const source = findTurnFooterSource({
    strategy: input.strategy,
    items: input.items,
    startIndex: input.index,
    boundaryAboveItems: input.boundaryAboveItems,
    boundaryAboveIndex: input.boundaryAboveIndex,
  });
  if (!source || input.auxiliaryTurnFooter?.itemId === source.item.id) {
    return null;
  }
  if (
    input.isTurnActive &&
    !responseBelowItem &&
    belowItem &&
    isAssistantErrorNotice(belowItem) &&
    !input.timingByItemId.has(source.item.id)
  ) {
    return null;
  }
  return createTurnFooterHost({
    item: source.item,
    items: source.items,
    index: source.index,
    timingByItemId: input.timingByItemId,
  });
}

function isToolSequenceItem(
  item: StreamItem | null,
): item is Extract<StreamItem, { kind: "tool_call" | "thought" | "todo_list" }> {
  return item?.kind === "tool_call" || item?.kind === "thought" || item?.kind === "todo_list";
}

function getToolSequence(input: {
  item: StreamItem;
  aboveItem: StreamItem | null;
  belowItem: StreamItem | null;
}): StreamToolSequence {
  if (!isToolSequenceItem(input.item)) {
    return "none";
  }

  const hasAbove =
    isToolSequenceItem(input.aboveItem) && continuesTurn(input.aboveItem, input.item);
  const hasBelow =
    isToolSequenceItem(input.belowItem) && continuesTurn(input.item, input.belowItem);
  if (hasAbove && hasBelow) {
    return "middle";
  }
  if (hasAbove) {
    return "last";
  }
  if (hasBelow) {
    return "first";
  }
  return "single";
}

function getSegmentNeighbor(input: {
  strategy: StreamStrategy;
  items: StreamItem[];
  index: number;
  relation: "above" | "below";
  boundaryIndex: number | null;
  boundaryItem: StreamItem | null;
}): StreamItem | null {
  const neighbor = input.strategy.getNeighborItem(input.items, input.index, input.relation);
  if (neighbor) {
    return neighbor;
  }
  if (input.index === input.boundaryIndex) {
    return input.boundaryItem;
  }
  return null;
}

// Last layout emitted for each stream item. A row only rerenders when its layout item identity
// changes, so an item whose render-relevant layout is unchanged must keep its previous object even
// when the surrounding array was rebuilt (a new row shifts every index in a newest-first list).
const previousLayoutItemByStreamItem = new WeakMap<StreamItem, StreamLayoutItem>();

function areTurnFooterHostsEqual(
  left: TurnFooterHost | null,
  right: TurnFooterHost | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.itemId === right.itemId &&
    left.timing === right.timing &&
    left.startIndex === right.startIndex &&
    left.items === right.items
  );
}

function areLayoutItemsEquivalent(previous: StreamLayoutItem, next: StreamLayoutItem): boolean {
  return (
    previous.item === next.item &&
    previous.aboveItem === next.aboveItem &&
    previous.belowItem === next.belowItem &&
    previous.gapBelow === next.gapBelow &&
    previous.assistantSpacing === next.assistantSpacing &&
    areTurnFooterHostsEqual(previous.completedFooter, next.completedFooter) &&
    previous.toolSequence === next.toolSequence &&
    previous.isFirstInUserGroup === next.isFirstInUserGroup &&
    previous.isLastInUserGroup === next.isLastInUserGroup &&
    previous.isLastInToolSequence === next.isLastInToolSequence &&
    previous.frameOrder === next.frameOrder &&
    previous.phase === next.phase
  );
}

function shareLayoutItem(next: StreamLayoutItem): StreamLayoutItem {
  const previous = previousLayoutItemByStreamItem.get(next.item);
  if (previous && areLayoutItemsEquivalent(previous, next)) {
    return previous;
  }
  previousLayoutItemByStreamItem.set(next.item, next);
  return next;
}

function layoutSegment(input: LayoutSegmentInput): StreamLayoutItem[] {
  return input.items.map((item, index) => layoutSegmentItem(input, item, index));
}

function layoutSegmentItem(
  input: LayoutSegmentInput,
  item: StreamItem,
  index: number,
): StreamLayoutItem {
  const aboveItem = getSegmentNeighbor({
    strategy: input.strategy,
    items: input.items,
    index,
    relation: "above",
    boundaryIndex: input.boundaryIndex,
    boundaryItem: input.boundaryAboveItem,
  });
  const belowItem = getSegmentNeighbor({
    strategy: input.strategy,
    items: input.items,
    index,
    relation: "below",
    boundaryIndex: input.boundaryIndex,
    boundaryItem: input.boundaryBelowItem,
  });
  // A notice can sit between two chunks in the same response. Keep a footer before
  // a trailing notice, but look past interleaved notices when checking membership.
  const responseBelowItem =
    belowItem && isAssistantErrorNotice(belowItem) && !isAssistantErrorNotice(item)
      ? (findResponseItem(
          input.strategy,
          input.items,
          input.strategy.getNeighborIndex(index, "below"),
        ) ?? input.boundaryBelowResponseItem)
      : belowItem;
  const completedFooter = resolveCompletedFooter({
    strategy: input.strategy,
    items: input.items,
    index,
    item,
    belowItem,
    responseBelowItem,
    isTurnActive: input.isTurnActive,
    timingByItemId: input.timingByItemId,
    auxiliaryTurnFooter: input.auxiliaryTurnFooter,
    boundaryAboveItems: input.boundaryAboveItems,
    boundaryAboveIndex: input.boundaryAboveIndex,
  });
  const assistantSpacing = getAssistantMessageSpacing({
    item,
    hasFooterBelow: completedFooter !== null || (input.hasAuxiliaryFooter && belowItem === null),
  });

  return shareLayoutItem({
    item,
    aboveItem,
    belowItem,
    gapBelow: completedFooter ? 0 : getGapBetweenStreamItems(item, belowItem),
    assistantSpacing,
    completedFooter,
    toolSequence: getToolSequence({ item, aboveItem, belowItem }),
    isFirstInUserGroup: item.kind === "user_message" && aboveItem?.kind !== "user_message",
    isLastInUserGroup: item.kind === "user_message" && belowItem?.kind !== "user_message",
    isLastInToolSequence:
      isToolSequenceItem(item) &&
      !(isToolSequenceItem(belowItem) && continuesTurn(item, belowItem)),
    frameOrder: input.frameOrder,
    phase: input.phase,
  });
}

// The history array owns the timing for completed history footers. The live boundary
// determines where those footers belong. Keying the first non-notice row below the
// boundary catches notice classification changes even when the boundary row keeps its ID.
const historyLayoutCache = new WeakMap<StreamItem[], Map<string, StreamLayoutItem[]>>();

function boundaryCacheKey(item: StreamItem | null): string {
  return [item?.id ?? "null", item?.kind ?? "null", item?.turnId ?? "null"].join(":");
}

function layoutCachedHistory(input: LayoutSegmentInput): StreamLayoutItem[] {
  if (input.items.length === 0) return [];

  const { boundaryBelowItem, boundaryBelowResponseItem } = input;
  // Changes in either boundary's turn membership can move a completed footer.
  const key = [
    input.frameOrder,
    input.boundaryIndex ?? "null",
    boundaryCacheKey(boundaryBelowItem),
    boundaryCacheKey(boundaryBelowResponseItem),
    input.isTurnActive ? "active" : "complete",
    input.auxiliaryTurnFooter?.itemId ?? "null",
    input.hasAuxiliaryFooter ? "footer" : "no-footer",
  ].join(":");
  let byKey = historyLayoutCache.get(input.items);
  if (!byKey) {
    byKey = new Map();
    historyLayoutCache.set(input.items, byKey);
  }
  const cached = byKey.get(key);
  if (cached) return cached;

  const history = layoutSegment(input);
  byKey.set(key, history);
  return history;
}

export function layoutStream(input: StreamLayoutInput): StreamLayout {
  const auxiliaryTurnFooter = resolveAuxiliaryTurnFooter(input);
  const hasAuxiliaryFooter = input.isTurnActive || auxiliaryTurnFooter !== null;
  const historyBoundaryIndex = input.strategy.getHistoryLiveBoundaryIndex(input.history);
  const liveHeadBoundaryIndex = input.strategy.getLiveHeadHistoryBoundaryIndex(input.liveHead);
  const historyBoundaryItem =
    historyBoundaryIndex === null ? null : (input.history[historyBoundaryIndex] ?? null);
  const liveHeadBoundaryItem =
    liveHeadBoundaryIndex === null ? null : (input.liveHead[liveHeadBoundaryIndex] ?? null);
  const liveHeadResponseItem =
    liveHeadBoundaryIndex === null
      ? null
      : findResponseItem(input.strategy, input.liveHead, liveHeadBoundaryIndex);
  const frameOrder = input.strategy.getFrameChildOrder();

  const history = layoutCachedHistory({
    strategy: input.strategy,
    items: input.history,
    timingByItemId: input.timingByItemId,
    auxiliaryTurnFooter,
    hasAuxiliaryFooter,
    frameOrder,
    boundaryIndex: historyBoundaryIndex,
    boundaryAboveItem: null,
    boundaryBelowItem: liveHeadBoundaryItem,
    boundaryBelowResponseItem: liveHeadResponseItem,
    isTurnActive: input.isTurnActive,
    boundaryAboveItems: null,
    boundaryAboveIndex: null,
    phase: "complete",
  });

  const liveHead = layoutSegment({
    strategy: input.strategy,
    items: input.liveHead,
    timingByItemId: input.timingByItemId,
    auxiliaryTurnFooter,
    hasAuxiliaryFooter,
    frameOrder,
    boundaryIndex: liveHeadBoundaryIndex,
    boundaryAboveItem: historyBoundaryItem,
    boundaryBelowItem: null,
    boundaryBelowResponseItem: null,
    isTurnActive: input.isTurnActive,
    boundaryAboveItems: input.history,
    boundaryAboveIndex: historyBoundaryIndex,
    phase: input.isTurnActive ? "streaming" : "complete",
  });

  return {
    history,
    liveHead,
    auxiliaryTurnFooter,
  };
}
