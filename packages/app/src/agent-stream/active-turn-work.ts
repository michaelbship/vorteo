import {
  isGroupableToolCall,
  type GroupableItem,
  type ToolCallRun,
} from "@/tool-calls/detail-level/grouping";
import { buildOverviewGroup } from "@/tool-calls/detail-level/overview/model";
import type {
  ToolCallDetailGroup,
  ToolCallDetailProjection,
} from "@/tool-calls/detail-level/projection";
import type { StreamItem } from "@/types/stream";
import { isTurnBoundary, isTurnTrigger } from "./turn-membership";

type GroupLookup = ToolCallDetailProjection["groupsByHostId"];

/**
 * A compaction ends the pinned segment like a trigger does. A long turn can compact many times;
 * hoisting every divider above one merged work row stacks them with nothing in between and hides
 * which work each one interrupted. Work before the latest compaction keeps its place in order.
 */
function findActiveSegmentBodyStart(items: readonly StreamItem[]): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (isTurnTrigger(item) || item.kind === "compaction") {
      return index + 1;
    }
    if (index > 0 && isTurnBoundary(items[index - 1] ?? null, item)) {
      return index;
    }
  }
  return 0;
}

function overlayGroupLookup(
  base: GroupLookup,
  removedIds: ReadonlySet<string>,
  added: { id: string; group: ToolCallDetailGroup } | null,
): GroupLookup {
  let sizeDelta = 0;
  for (const id of removedIds) {
    if (base.has(id)) sizeDelta -= 1;
  }
  if (added && (!base.has(added.id) || removedIds.has(added.id))) {
    sizeDelta += 1;
  }
  return {
    size: base.size + sizeDelta,
    get: (id) => {
      if (added && id === added.id) return added.group;
      if (removedIds.has(id)) return undefined;
      return base.get(id);
    },
    has: (id) => {
      if (added && id === added.id) return true;
      if (removedIds.has(id)) return false;
      return base.has(id);
    },
  };
}

interface ActiveSegmentPartition {
  nonWorkTail: StreamItem[];
  nonWorkHead: StreamItem[];
  workCalls: GroupableItem[];
  replacedGroupHostIds: Set<string>;
  hasNonWorkAfterWork: boolean;
}

function partitionActiveSegment(input: {
  tailBody: readonly StreamItem[];
  headBody: readonly StreamItem[];
  groupsByHostId: GroupLookup;
  autoExpandReasoning: boolean;
}): ActiveSegmentPartition {
  const nonWorkTail: StreamItem[] = [];
  const nonWorkHead: StreamItem[] = [];
  const workCalls: GroupableItem[] = [];
  const replacedGroupHostIds = new Set<string>();
  let sawWork = false;
  let hasNonWorkAfterWork = false;

  const visit = (item: StreamItem, targetNonWork: StreamItem[]) => {
    const existingGroup = input.groupsByHostId.get(item.id);
    if (existingGroup) {
      replacedGroupHostIds.add(item.id);
      workCalls.push(...existingGroup.run.calls);
      sawWork = true;
      return;
    }
    if (isGroupableToolCall(item, input.autoExpandReasoning)) {
      workCalls.push(item);
      sawWork = true;
      return;
    }
    if (sawWork) {
      hasNonWorkAfterWork = true;
    }
    targetNonWork.push(item);
  };

  for (const item of input.tailBody) visit(item, nonWorkTail);
  for (const item of input.headBody) visit(item, nonWorkHead);

  return {
    nonWorkTail,
    nonWorkHead,
    workCalls,
    replacedGroupHostIds,
    hasNonWorkAfterWork,
  };
}

/**
 * While a turn is running in overview/collapsed modes, keep mid-turn progress notes readable
 * above and pin one live expandable work row at the bottom right above the running turn footer.
 * Completed turns and Full display mode keep strict chronological order.
 */
export function pinActiveTurnWork<T extends ToolCallDetailProjection>(
  projection: T,
  input: {
    enabled: boolean;
    isTailActive: boolean;
    autoExpandReasoning?: boolean;
  },
): T {
  if (!input.enabled || (!input.isTailActive && projection.head.length === 0)) {
    return projection;
  }

  const headBoundaryStart = findActiveSegmentBodyStart(projection.head);
  const tailActive = input.isTailActive && headBoundaryStart === 0;
  const tailBodyStart = tailActive
    ? findActiveSegmentBodyStart(projection.tail)
    : projection.tail.length;
  const headBodyStart = tailActive ? 0 : headBoundaryStart;

  const partition = partitionActiveSegment({
    tailBody: projection.tail.slice(tailBodyStart),
    headBody: projection.head.slice(headBodyStart),
    groupsByHostId: projection.groupsByHostId,
    autoExpandReasoning: input.autoExpandReasoning ?? false,
  });

  if (partition.workCalls.length === 0 || !partition.hasNonWorkAfterWork) {
    return projection;
  }

  const first = partition.workCalls[0]!;
  const latest = partition.workCalls.at(-1)!;
  const run: ToolCallRun = {
    id: first.id,
    calls: partition.workCalls,
    latest,
    isSealed: false,
  };
  const host: GroupableItem = partition.workCalls.length === 1 ? latest : { ...latest, id: run.id };
  const pinnedGroup = partition.workCalls.length > 1 ? buildOverviewGroup(run) : null;

  const tailPrefix = projection.tail.slice(0, tailBodyStart);
  const headPrefix = projection.head.slice(0, headBodyStart);
  const nextTail = [...tailPrefix, ...partition.nonWorkTail];
  const nextHead = [...headPrefix, ...partition.nonWorkHead];

  const hostInHead = nextHead.length > 0;
  if (hostInHead) {
    nextHead.push(host);
  } else {
    nextTail.push(host);
  }

  const addedGroup = pinnedGroup ? { id: host.id, group: pinnedGroup } : null;
  const groupsByHostId =
    addedGroup || partition.replacedGroupHostIds.size > 0
      ? overlayGroupLookup(projection.groupsByHostId, partition.replacedGroupHostIds, addedGroup)
      : projection.groupsByHostId;
  const historyGroupUpdatesByHostId =
    (!hostInHead && addedGroup) || partition.replacedGroupHostIds.size > 0
      ? overlayGroupLookup(
          projection.historyGroupUpdatesByHostId,
          partition.replacedGroupHostIds,
          hostInHead ? null : addedGroup,
        )
      : projection.historyGroupUpdatesByHostId;

  return {
    ...projection,
    tail: nextTail,
    head: nextHead,
    groupsByHostId,
    historyGroupUpdatesByHostId,
  };
}
