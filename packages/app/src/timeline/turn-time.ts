import type { StreamItem } from "@/types/stream";
import { startsNewTurn, isTurnTrigger } from "@/agent-stream/turn-membership";

export interface TurnTiming {
  completedAt: Date;
  durationMs: number | null;
  /** The model the provider reported for the turn's latest reply that reported one. */
  model?: string;
}

export interface StreamTurnTiming {
  byItemId: Map<string, TurnTiming>;
  runningStartedAt: Date | null;
}

interface OpenTurn {
  userAt: Date | null;
  lastItemAt: Date | null;
  assistantIds: readonly string[];
  model: string | undefined;
  /** The run this turn belongs to, from its first row that carries one. */
  turnId: string | undefined;
  /** When the owner switched account or model after this turn's last working row. */
  switchedAt: Date | null;
  /** The last row of any kind; turn boundaries follow the layout's, which counts every row. */
  previousItem: StreamItem | null;
  /** The last row that was this turn's work. */
  lastWorkItem: StreamItem | null;
}

interface HeadTurnTiming {
  additions: Map<string, TurnTiming>;
  byItemId: Map<string, TurnTiming>;
}

interface TailTurnTiming {
  completed: Map<string, TurnTiming>;
  openTurn: OpenTurn;
  lastHead: HeadTurnTiming | null;
}

const EMPTY_OPEN_TURN: OpenTurn = {
  userAt: null,
  lastItemAt: null,
  assistantIds: [],
  model: undefined,
  turnId: undefined,
  switchedAt: null,
  previousItem: null,
  lastWorkItem: null,
};

function closeTurn(turn: OpenTurn, into: Map<string, TurnTiming>): void {
  if (!turn.lastItemAt) {
    return;
  }
  const timing: TurnTiming = {
    completedAt: turn.lastItemAt,
    durationMs: turn.userAt ? Math.max(0, turn.lastItemAt.getTime() - turn.userAt.getTime()) : null,
    ...(turn.model ? { model: turn.model } : {}),
  };
  let footerIds = turn.assistantIds;
  if (footerIds.length === 0 && turn.lastWorkItem?.kind === "tool_call") {
    footerIds = [turn.lastWorkItem.id];
  }
  for (const id of footerIds) {
    into.set(id, timing);
  }
}

/**
 * Whether a row is part of the turn's work, so its time can end the turn. A switch marker is the
 * owner's action between turns. Once a turn has a run identity, a row without one, such as an
 * later owner command, plugin row or daemon notice, cannot extend it. Legacy assistant replies
 * still count as work even when they have no turn ID.
 * Without this, a turn that stopped days ago would appear to have worked until the row arrived.
 */
function isTurnWork(item: StreamItem, turnId: string | undefined): boolean {
  if (item.kind === "profile_switch") return false;
  if (item.kind === "assistant_message") return true;
  return turnId === undefined || item.turnId !== undefined || isTurnTrigger(item);
}

function walkTurns(
  items: readonly StreamItem[],
  from: OpenTurn,
  into: Map<string, TurnTiming>,
): OpenTurn {
  const turn: OpenTurn & { assistantIds: string[] } = {
    ...from,
    assistantIds: [...from.assistantIds],
  };
  for (const item of items) {
    if (!isTurnWork(item, turn.turnId)) {
      if (item.kind === "profile_switch") turn.switchedAt = item.timestamp;
      turn.previousItem = item;
      continue;
    }
    // A new run identity also ends the turn's timing, even where a switch marker keeps the rows
    // together on screen, so the new run never inherits the stopped run's start. So does a switch
    // itself: it needs an idle thread and closes its session, so any work after it is a new run,
    // even when the new session numbers its turns from the start and repeats the old identity.
    const changesRun =
      turn.switchedAt !== null ||
      (turn.turnId !== undefined && item.turnId !== undefined && item.turnId !== turn.turnId);
    if (startsNewTurn(item, turn.previousItem) || changesRun) {
      closeTurn(turn, into);
      // A turn with no visible prompt after a switch began with the owner's switch.
      turn.userAt = isTurnTrigger(item) ? item.timestamp : turn.switchedAt;
      turn.lastItemAt = null;
      turn.assistantIds = [];
      turn.model = undefined;
      turn.turnId = undefined;
      turn.lastWorkItem = null;
    }
    turn.turnId ??= item.turnId;
    turn.switchedAt = null;
    turn.lastItemAt = item.timestamp;
    if (item.kind === "assistant_message") {
      turn.assistantIds.push(item.id);
      turn.model = item.model ?? turn.model;
    }
    turn.previousItem = item;
    turn.lastWorkItem = item;
  }
  return turn;
}

function areTimingsEqual(a: Map<string, TurnTiming>, b: Map<string, TurnTiming>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [id, timing] of a) {
    const other = b.get(id);
    if (
      !other ||
      other.completedAt.getTime() !== timing.completedAt.getTime() ||
      other.durationMs !== timing.durationMs ||
      other.model !== timing.model
    ) {
      return false;
    }
  }
  return true;
}

// The tail walk is cached by array identity so a streamed delta, which only replaces the
// head, walks the head from the carried open turn. The returned Map keeps its identity
// while the head adds no completed turn, so memos keyed on it do not miss per tick.
const tailTurnTimingCache = new WeakMap<StreamItem[], TailTurnTiming>();

function getTailTurnTiming(tail: StreamItem[]): TailTurnTiming {
  const cached = tailTurnTimingCache.get(tail);
  if (cached) {
    return cached;
  }
  const completed = new Map<string, TurnTiming>();
  const openTurn = walkTurns(tail, EMPTY_OPEN_TURN, completed);
  const timing: TailTurnTiming = { completed, openTurn, lastHead: null };
  tailTurnTimingCache.set(tail, timing);
  return timing;
}

function resolveByItemId(
  tail: TailTurnTiming,
  additions: Map<string, TurnTiming>,
): Map<string, TurnTiming> {
  if (additions.size === 0) {
    return tail.completed;
  }
  if (tail.lastHead && areTimingsEqual(tail.lastHead.additions, additions)) {
    return tail.lastHead.byItemId;
  }
  const byItemId = new Map(tail.completed);
  for (const [id, timing] of additions) {
    byItemId.set(id, timing);
  }
  tail.lastHead = { additions, byItemId };
  return byItemId;
}

export function deriveStreamTurnTiming(params: {
  isTurnActive: boolean;
  activeTurnStartedAt: Date | null;
  tail: StreamItem[];
  head: StreamItem[];
}): StreamTurnTiming {
  const tail = getTailTurnTiming(params.tail);
  const additions = new Map<string, TurnTiming>();
  const openTurn = walkTurns(params.head, tail.openTurn, additions);
  // A switch closes the previous session even before the new run emits its first row.
  if (!params.isTurnActive || openTurn.switchedAt !== null) {
    closeTurn(openTurn, additions);
  }
  return {
    byItemId: resolveByItemId(tail, additions),
    runningStartedAt: params.isTurnActive ? params.activeTurnStartedAt : null,
  };
}
