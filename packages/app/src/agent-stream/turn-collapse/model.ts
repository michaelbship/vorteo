import { isTurnBoundary, isTurnTrigger } from "../turn-membership";
import {
  getStreamItemMessageId,
  type StreamItem,
  type ThoughtItem,
  type ToolCallItem,
} from "@/types/stream";
import { summarizeToolCalls, type OverviewSummary } from "@/tool-calls/detail-level/overview/model";
import { publishedArtifactOfToolCall } from "@/previews/model";

export interface TurnSummary {
  tools: OverviewSummary;
}

export interface CollapsedTurn {
  /** The input or first loaded row that carries the turn's summary line. */
  hostId: string;
  expanded: boolean;
  summary: TurnSummary;
}

export interface TurnCollapse {
  tail: StreamItem[];
  turnsByHostId: ReadonlyMap<string, CollapsedTurn>;
  /** Rows of expanded turns, which render inside the turn's indent rail. */
  nestedItemIds: ReadonlySet<string>;
  /** The turn a folded message belongs to, for surfaces that must reveal it. */
  hostIdByFoldedMessageId: ReadonlyMap<string, string>;
  /** Mounted rows replaced by a closed turn's host, for preserving the reading position. */
  hostIdByHiddenRowId: ReadonlyMap<string, string>;
}

export interface CollapseTurnsInput {
  tail: StreamItem[];
  /** The latest turn is still producing output, so it stays unfolded. */
  isLatestTurnOpen: boolean;
  expandedHostIds: ReadonlySet<string>;
  /** The calls a tool-call group row stands for; undefined for a single call. */
  getGroupedCalls: (itemId: string) => readonly (ToolCallItem | ThoughtItem)[] | undefined;
}

const EMPTY_TURNS: ReadonlyMap<string, CollapsedTurn> = new Map();
const EMPTY_IDS: ReadonlySet<string> = new Set();
const EMPTY_HOSTS: ReadonlyMap<string, string> = new Map();

function summarizeTurn(
  items: readonly StreamItem[],
  getGroupedCalls: CollapseTurnsInput["getGroupedCalls"],
): TurnSummary {
  const calls: (ToolCallItem | ThoughtItem)[] = [];
  for (const item of items) {
    if ((item.kind === "tool_call" || item.kind === "thought") && !isTurnTrigger(item))
      calls.push(...(getGroupedCalls(item.id) ?? [item]));
  }
  return { tools: summarizeToolCalls(calls) };
}

function hasWork(summary: TurnSummary): boolean {
  const { paseoActions, thoughtCount: _thoughtCount, ...counts } = summary.tools;
  return Object.keys(paseoActions).length > 0 || Object.values(counts).some((count) => count > 0);
}

/**
 * An assistant reply followed by an idle pause before the next event indicates the agent yielded
 * to the user and later woke up without an explicit trigger row (e.g. a session reusing one
 * turnId across background wakeups). Continuous in-turn commentary before a tool call fires
 * immediately and folds behind the turn summary.
 */
const YIELDED_REPLY_GAP_MS = 15_000;

function isYieldedAssistantReply(
  item: Extract<StreamItem, { kind: "assistant_message" }>,
  next: StreamItem | undefined,
): boolean {
  return (
    next !== undefined &&
    next.timestamp.getTime() - item.timestamp.getTime() >= YIELDED_REPLY_GAP_MS
  );
}

function staysVisibleWhenCollapsed(item: StreamItem, next: StreamItem | undefined): boolean {
  if (isTurnTrigger(item) || item.kind === "compaction") return true;
  // A published artifact is drawn as a tile the owner opens from the conversation.
  if (item.kind === "tool_call" && publishedArtifactOfToolCall(item) !== null) return true;
  if (item.kind === "assistant_message") {
    return isYieldedAssistantReply(item, next);
  }
  return false;
}

function findLastAssistantIndex(tail: StreamItem[], start: number, end: number): number {
  for (let index = end - 1; index >= start; index -= 1) {
    if (tail[index]?.kind === "assistant_message") return index;
  }
  return -1;
}

/**
 * Folds each answered turn into its user message: tool calls, reasoning and in-turn commentary
 * before the reply collapse into one summary line, while wakeup-separated segments and yielded
 * assistant replies stay readable in chronological order. A turn folds only once it is complete,
 * its host message is loaded, and it has foldable work or folded commentary before its reply.
 * Reasoning is revealed only when the turn opens.
 */
export function collapseTurns(input: CollapseTurnsInput): TurnCollapse {
  const { tail } = input;
  const output: StreamItem[] = [];
  const turnsByHostId = new Map<string, CollapsedTurn>();
  const nestedItemIds = new Set<string>();
  const hostIdByFoldedMessageId = new Map<string, string>();
  const hostIdByHiddenRowId = new Map<string, string>();

  const flushSegment = (
    host: StreamItem | undefined,
    segStart: number,
    segEnd: number,
    isClosed: boolean,
  ) => {
    const replyIndex = findLastAssistantIndex(tail, segStart, segEnd);
    if (
      !host ||
      (host.kind !== "user_message" && host.kind !== "tool_call") ||
      !isClosed ||
      replyIndex <= segStart
    ) {
      output.push(...tail.slice(segStart, segEnd));
      return;
    }
    const folded = tail.slice(segStart, replyIndex);
    const keepVisibleIds = new Set<string>();
    for (let offset = 0; offset < folded.length; offset += 1) {
      const item = folded[offset]!;
      const next = tail[segStart + offset + 1];
      if (staysVisibleWhenCollapsed(item, next)) {
        keepVisibleIds.add(item.id);
      }
    }
    const summary = summarizeTurn(folded, input.getGroupedCalls);
    const hasFoldedAssistant = folded.some(
      (item) => item.kind === "assistant_message" && !keepVisibleIds.has(item.id),
    );
    if (!hasWork(summary) && !hasFoldedAssistant) {
      output.push(...tail.slice(segStart, segEnd));
      return;
    }
    const expanded = input.expandedHostIds.has(host.id);
    turnsByHostId.set(host.id, { hostId: host.id, expanded, summary });
    const revealed = expanded
      ? folded.flatMap<StreamItem>((item) =>
          item.kind === "tool_call" || item.kind === "thought"
            ? [...(input.getGroupedCalls(item.id) ?? [item])]
            : [item],
        )
      : folded;
    for (const item of revealed) {
      if (keepVisibleIds.has(item.id)) continue;
      hostIdByFoldedMessageId.set(getStreamItemMessageId(item), host.id);
      if (expanded) nestedItemIds.add(item.id);
      else hostIdByHiddenRowId.set(item.id, host.id);
    }
    output.push(...(expanded ? revealed : folded.filter((item) => keepVisibleIds.has(item.id))));
    output.push(...tail.slice(replyIndex, segEnd));
  };

  let runStart = 0;
  const flushRun = (runEnd: number) => {
    const isRunClosed = runEnd < tail.length || !input.isLatestTurnOpen;
    let segStart = runStart;
    let segHost = tail[runStart - 1];
    let sawAssistantInSegment = false;

    for (let index = runStart; index < runEnd; index += 1) {
      const item = tail[index]!;
      if (item.kind === "assistant_message") {
        sawAssistantInSegment = true;
        continue;
      }
      if (sawAssistantInSegment && isTurnTrigger(item)) {
        // An assistant reply was already delivered before this wakeup trigger, so close the
        // preceding segment as its own turn and let the wakeup host its continuation.
        flushSegment(segHost, segStart, index, true);
        output.push(item);
        segHost = item;
        segStart = index + 1;
        sawAssistantInSegment = false;
      }
    }
    flushSegment(segHost, segStart, runEnd, isRunClosed);
  };

  for (let index = 0; index < tail.length; index += 1) {
    if (
      !(index === 0 && isTurnTrigger(tail[index]!)) &&
      !isTurnBoundary(tail[index - 1] ?? null, tail[index] ?? null)
    )
      continue;
    flushRun(index);
    output.push(tail[index]!);
    runStart = index + 1;
  }
  flushRun(tail.length);

  if (turnsByHostId.size === 0) {
    return {
      tail,
      turnsByHostId: EMPTY_TURNS,
      nestedItemIds: EMPTY_IDS,
      hostIdByFoldedMessageId: EMPTY_HOSTS,
      hostIdByHiddenRowId: EMPTY_HOSTS,
    };
  }
  return {
    tail:
      output.length === tail.length && output.every((item, index) => item === tail[index])
        ? tail
        : output,
    turnsByHostId,
    nestedItemIds,
    hostIdByFoldedMessageId,
    hostIdByHiddenRowId,
  };
}
