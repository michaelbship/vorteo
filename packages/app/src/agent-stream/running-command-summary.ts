import type { StreamItem } from "@/types/stream";
import { isAgentToolCallItem } from "@/types/stream";
import { buildToolCallDisplayModel } from "@/utils/tool-call-display";

export type RunningActivityKind = "command" | "thought";

export interface RunningCommandActivity {
  id: string;
  kind?: RunningActivityKind;
  text: string;
}

export type TypewriterPhase = "idle" | "typing" | "deleting";

export interface TypewriterState {
  phase: TypewriterPhase;
  displayed: string;
  displayedKind: RunningActivityKind;
  targetId: string | null;
  targetKind: RunningActivityKind;
  targetText: string;
}

export const TYPEWRITER_TYPE_STEP_MS = 18;
export const TYPEWRITER_DELETE_STEP_MS = 12;

const MAX_COMMAND_SUMMARY_LENGTH = 110;
// Wait until a newly started thought paragraph/sentence has a couple words before switching lines.
const MIN_NEW_THOUGHT_SEGMENT_LENGTH = 12;

function firstNonEmptyLine(value: string): string {
  for (const rawLine of value.split(/\r?\n/)) {
    const collapsed = rawLine.replace(/\s+/g, " ").trim();
    if (collapsed.length > 0) return collapsed;
  }
  return "";
}

function truncateSummary(text: string): string {
  if (text.length <= MAX_COMMAND_SUMMARY_LENGTH) return text;
  return `${text.slice(0, MAX_COMMAND_SUMMARY_LENGTH - 1).trimEnd()}…`;
}

function truncateTrailingThought(text: string): string {
  if (text.length <= MAX_COMMAND_SUMMARY_LENGTH) return text;
  const budget = MAX_COMMAND_SUMMARY_LENGTH - 1;
  const slice = text.slice(text.length - budget);
  const firstSpace = slice.indexOf(" ");
  const snapped =
    firstSpace > 0 && firstSpace < Math.floor(budget / 3)
      ? slice.slice(firstSpace + 1).trimStart()
      : slice.trimStart();
  return `…${snapped}`;
}

function cleanThoughtLine(rawLine: string): string {
  return rawLine
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/(^|\s)\*([^*]+)\*(?=\s|$|[.,!?;:])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

function pickLatestThoughtSegment(segments: readonly string[]): string {
  if (segments.length === 0) return "";
  const latest = segments[segments.length - 1]!;
  if (latest.length >= MIN_NEW_THOUGHT_SEGMENT_LENGTH || segments.length === 1) {
    return latest;
  }
  return segments[segments.length - 2]!;
}

function summarizeThoughtItem(
  item: Extract<StreamItem, { kind: "thought" }>,
): RunningCommandActivity | null {
  const cleanedLines = item.text
    .split(/\r?\n/)
    .map(cleanThoughtLine)
    .filter((line) => line.length > 0);
  if (cleanedLines.length === 0) return null;

  let active = pickLatestThoughtSegment(cleanedLines);
  if (active.length > MAX_COMMAND_SUMMARY_LENGTH) {
    const sentences = active
      .split(/(?<=[.!?])\s+/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (sentences.length > 1) {
      active = pickLatestThoughtSegment(sentences);
    }
  }

  return {
    id: item.id,
    kind: "thought",
    text: truncateTrailingThought(active),
  };
}

function formatActivityLabel(isShell: boolean, displayName: string, summaryLine: string): string {
  if (isShell) return summaryLine || displayName;
  if (summaryLine) return `${displayName} ${summaryLine}`;
  return displayName;
}

function summarizeToolCallItem(
  item: Extract<StreamItem, { kind: "tool_call" }>,
  cwd?: string,
): RunningCommandActivity | null {
  if (!isAgentToolCallItem(item)) return null;
  const { data } = item.payload;
  const display = buildToolCallDisplayModel({
    name: data.name,
    agentMessage: data.agentMessage,
    status: data.status,
    error: data.error,
    detail: data.detail,
    metadata: data.metadata,
    cwd,
  });

  const summaryLine = display.summary ? firstNonEmptyLine(display.summary) : "";
  const label = formatActivityLabel(data.detail.type === "shell", display.displayName, summaryLine);
  const normalized = label.replace(/\s+/g, " ").trim();
  if (!normalized) return null;

  return {
    id: data.callId || item.id,
    kind: "command",
    text: truncateSummary(normalized),
  };
}

function summarizeStreamItem(
  item: StreamItem,
  cwd?: string,
): {
  activity: RunningCommandActivity;
  inFlight: boolean;
} | null {
  if (isAgentToolCallItem(item)) {
    const summary = summarizeToolCallItem(item, cwd);
    if (!summary) return null;
    return { activity: summary, inFlight: item.payload.data.status === "running" };
  }
  if (item.kind === "thought") {
    const summary = summarizeThoughtItem(item);
    if (!summary) return null;
    return { activity: summary, inFlight: item.status === "loading" };
  }
  return null;
}

function scanCurrentTurnActivity(
  list: readonly StreamItem[] | null | undefined,
  cwd?: string,
): {
  active: RunningCommandActivity | null;
  latest: RunningCommandActivity | null;
  hitUserBoundary: boolean;
} {
  let latest: RunningCommandActivity | null = null;
  if (!list || list.length === 0) {
    return { active: null, latest: null, hitUserBoundary: false };
  }
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const item = list[index]!;
    if (item.kind === "user_message") {
      return { active: null, latest, hitUserBoundary: true };
    }
    const summarized = summarizeStreamItem(item, cwd);
    if (!summarized) continue;
    if (!latest) latest = summarized.activity;
    if (summarized.inFlight) {
      return { active: summarized.activity, latest, hitUserBoundary: false };
    }
  }
  return { active: null, latest, hitUserBoundary: false };
}

/**
 * Finds the most recent tool/command or live thinking summary in the current in-flight turn
 * (never crossing back past the turn's `user_message`). Prefers the newest actively running
 * command or actively streaming thought; falls back to the newest completed command or thought
 * in this turn, skipping empty/redacted thoughts.
 */
export function resolveLatestTurnActivity(
  items: readonly StreamItem[],
  head: readonly StreamItem[] | null | undefined,
  cwd?: string,
): RunningCommandActivity | null {
  const fromHead = scanCurrentTurnActivity(head, cwd);
  if (fromHead.active) return fromHead.active;
  if (fromHead.hitUserBoundary) return fromHead.latest;

  const fromItems = scanCurrentTurnActivity(items, cwd);
  if (fromItems.active) return fromItems.active;
  return fromHead.latest ?? fromItems.latest;
}

export function createInitialTypewriterState(
  activity: RunningCommandActivity | null,
  reducedMotion: boolean,
): TypewriterState {
  const kind = activity?.kind ?? "command";
  if (!activity) {
    return {
      phase: "idle",
      displayed: "",
      displayedKind: "command",
      targetId: null,
      targetKind: "command",
      targetText: "",
    };
  }
  if (reducedMotion) {
    return {
      phase: "idle",
      displayed: activity.text,
      displayedKind: kind,
      targetId: activity.id,
      targetKind: kind,
      targetText: activity.text,
    };
  }
  return {
    phase: "typing",
    displayed: "",
    displayedKind: kind,
    targetId: activity.id,
    targetKind: kind,
    targetText: activity.text,
  };
}

function findSlidingWindowOverlap(displayed: string, nextText: string): string | null {
  if (!nextText.startsWith("…") || displayed.length === 0) return null;
  const prevCore = displayed.startsWith("…") ? displayed.slice(1) : displayed;
  const nextBody = nextText.slice(1);
  const anchorLen = Math.min(24, prevCore.length, nextBody.length);
  if (anchorLen < MIN_NEW_THOUGHT_SEGMENT_LENGTH) return null;
  const anchor = nextBody.slice(0, anchorLen);
  const matchIndex = prevCore.indexOf(anchor);
  if (matchIndex < 0) return null;
  const shared = prevCore.slice(matchIndex);
  if (!nextBody.startsWith(shared)) return null;
  return `…${shared}`;
}

function tryContinueStreamingTarget(
  state: TypewriterState,
  nextId: string | null,
  nextKind: RunningActivityKind,
  nextText: string,
): TypewriterState | null {
  if (state.targetId !== nextId || state.displayedKind !== nextKind || state.phase === "deleting") {
    return null;
  }
  const nextDisplayed = nextText.startsWith(state.displayed)
    ? state.displayed
    : findSlidingWindowOverlap(state.displayed, nextText);
  if (nextDisplayed === null) return null;
  return {
    ...state,
    displayed: nextDisplayed,
    phase: nextDisplayed.length < nextText.length ? "typing" : "idle",
    targetId: nextId,
    targetKind: nextKind,
    targetText: nextText,
  };
}

/**
 * Reconciles a new incoming activity target with the current typewriter state.
 * Streams appended tokens smoothly onto the same thought line without flickering; when a new
 * command runs or thinking shifts to a new paragraph/sentence, rapidly deletes before typing.
 */
export function syncTypewriterTarget(
  state: TypewriterState,
  activity: RunningCommandActivity | null,
  reducedMotion: boolean,
): TypewriterState {
  const nextId = activity?.id ?? null;
  const nextKind = activity?.kind ?? "command";
  const nextText = activity?.text ?? "";
  if (state.targetId === nextId && state.targetKind === nextKind && state.targetText === nextText) {
    return state;
  }
  if (reducedMotion) {
    return {
      phase: "idle",
      displayed: nextText,
      displayedKind: nextKind,
      targetId: nextId,
      targetKind: nextKind,
      targetText: nextText,
    };
  }
  if (!nextText) {
    return state.displayed.length > 0
      ? { ...state, phase: "deleting", targetId: null, targetKind: "command", targetText: "" }
      : {
          phase: "idle",
          displayed: "",
          displayedKind: "command",
          targetId: null,
          targetKind: "command",
          targetText: "",
        };
  }
  const continued = tryContinueStreamingTarget(state, nextId, nextKind, nextText);
  if (continued) return continued;
  if (state.displayed.length > 0) {
    return {
      ...state,
      phase: "deleting",
      targetId: nextId,
      targetKind: nextKind,
      targetText: nextText,
    };
  }
  return {
    phase: "typing",
    displayed: "",
    displayedKind: nextKind,
    targetId: nextId,
    targetKind: nextKind,
    targetText: nextText,
  };
}

/** Advances the typewriter state by one animation tick. */
export function stepTypewriterState(state: TypewriterState): TypewriterState {
  if (state.phase === "deleting") {
    const deleteChunk = Math.max(3, Math.ceil(state.displayed.length / 8));
    const remaining = state.displayed.slice(0, Math.max(0, state.displayed.length - deleteChunk));
    if (remaining.length === 0) {
      return {
        ...state,
        displayed: "",
        displayedKind: state.targetKind,
        phase: state.targetText.length > 0 ? "typing" : "idle",
      };
    }
    return { ...state, displayed: remaining };
  }

  if (state.phase === "typing") {
    if (state.displayed.length >= state.targetText.length) {
      return { ...state, displayed: state.targetText, phase: "idle" };
    }
    const typeChunk = Math.max(1, Math.ceil(state.targetText.length / 36));
    const nextLength = Math.min(state.targetText.length, state.displayed.length + typeChunk);
    const nextDisplayed = state.targetText.slice(0, nextLength);
    return {
      ...state,
      displayed: nextDisplayed,
      phase: nextLength >= state.targetText.length ? "idle" : "typing",
    };
  }

  return state;
}
