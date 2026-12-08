import type { StreamItem } from "@/types/stream";
import { isAgentToolCallItem } from "@/types/stream";
import { buildToolCallDisplayModel } from "@/utils/tool-call-display";

export interface RunningCommandActivity {
  id: string;
  text: string;
}

export type TypewriterPhase = "idle" | "typing" | "deleting";

export interface TypewriterState {
  phase: TypewriterPhase;
  displayed: string;
  targetId: string | null;
  targetText: string;
}

export const TYPEWRITER_TYPE_STEP_MS = 18;
export const TYPEWRITER_DELETE_STEP_MS = 12;

const MAX_COMMAND_SUMMARY_LENGTH = 110;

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
    text: truncateSummary(normalized),
  };
}

function scanCurrentTurnToolCall(
  list: readonly StreamItem[] | null | undefined,
  cwd?: string,
): {
  running: RunningCommandActivity | null;
  latest: RunningCommandActivity | null;
  hitUserBoundary: boolean;
} {
  let latest: RunningCommandActivity | null = null;
  if (!list || list.length === 0) {
    return { running: null, latest: null, hitUserBoundary: false };
  }
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const item = list[index]!;
    if (item.kind === "user_message") {
      return { running: null, latest, hitUserBoundary: true };
    }
    if (!isAgentToolCallItem(item)) continue;
    const summary = summarizeToolCallItem(item, cwd);
    if (!summary) continue;
    if (!latest) latest = summary;
    if (item.payload.data.status === "running") {
      return { running: summary, latest, hitUserBoundary: false };
    }
  }
  return { running: null, latest, hitUserBoundary: false };
}

/**
 * Finds the most recent tool/command summary in the current in-flight turn (never crossing back
 * past the turn's `user_message`). Prefers a currently running tool call when present; otherwise
 * falls back to the most recently completed command in this turn.
 */
export function resolveLatestTurnActivity(
  items: readonly StreamItem[],
  head: readonly StreamItem[] | null | undefined,
  cwd?: string,
): RunningCommandActivity | null {
  const fromHead = scanCurrentTurnToolCall(head, cwd);
  if (fromHead.running) return fromHead.running;
  if (fromHead.hitUserBoundary) return fromHead.latest;

  const fromItems = scanCurrentTurnToolCall(items, cwd);
  if (fromItems.running) return fromItems.running;
  return fromHead.latest ?? fromItems.latest;
}

export function createInitialTypewriterState(
  activity: RunningCommandActivity | null,
  reducedMotion: boolean,
): TypewriterState {
  if (!activity) {
    return { phase: "idle", displayed: "", targetId: null, targetText: "" };
  }
  if (reducedMotion) {
    return {
      phase: "idle",
      displayed: activity.text,
      targetId: activity.id,
      targetText: activity.text,
    };
  }
  return {
    phase: "typing",
    displayed: "",
    targetId: activity.id,
    targetText: activity.text,
  };
}

/**
 * Reconciles a new incoming command target with the current typewriter state.
 * When a new command arrives while text is visible, switches to rapid deletion first before
 * typing the new summary in.
 */
export function syncTypewriterTarget(
  state: TypewriterState,
  activity: RunningCommandActivity | null,
  reducedMotion: boolean,
): TypewriterState {
  const nextId = activity?.id ?? null;
  const nextText = activity?.text ?? "";
  if (state.targetId === nextId && state.targetText === nextText) {
    return state;
  }
  if (reducedMotion) {
    return {
      phase: "idle",
      displayed: nextText,
      targetId: nextId,
      targetText: nextText,
    };
  }
  if (!nextText) {
    return state.displayed.length > 0
      ? { ...state, phase: "deleting", targetId: null, targetText: "" }
      : { phase: "idle", displayed: "", targetId: null, targetText: "" };
  }
  if (state.displayed.length > 0) {
    return {
      ...state,
      phase: "deleting",
      targetId: nextId,
      targetText: nextText,
    };
  }
  return {
    phase: "typing",
    displayed: "",
    targetId: nextId,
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
