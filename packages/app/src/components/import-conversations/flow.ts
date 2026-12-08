import type { ImportConversationResultItem } from "@getpaseo/client/internal/daemon-client";
import {
  type ConversationSelection,
  getSessionKey,
  type SelectionMode,
} from "@/components/import-conversations/model";

/**
 * Every transition of the Bring in conversations sheet. Host answers arrive as
 * actions carrying the attempt they belong to, so a late answer for an earlier
 * attempt is dropped here rather than in the component.
 */

export type Step = "found" | "choose" | "check" | "run";
export type SideSheet = "what-to-know" | "other-computer";

export interface RunState {
  /** The attempt whose answers are still accepted; a retry starts a new one. */
  attempt: number;
  running: boolean;
  /** The owner asked the Host to stop before its next conversation. */
  stopping: boolean;
  newProjects: "create" | "skip";
  /** Of the current attempt: how many it sent and how many the Host has answered. */
  total: number;
  done: number;
  /** The latest result for each conversation, across attempts. */
  results: ReadonlyMap<string, ImportConversationResultItem>;
  /** Conversations whose outcome a lost connection hid at some point. */
  lostBefore: ReadonlySet<string>;
  /** Conversations that ended an earlier attempt with no thread. */
  failedBefore: ReadonlySet<string>;
  /** Conversations the Host has answered for in the current attempt. */
  answered: ReadonlySet<string>;
}

export interface FlowState {
  step: Step;
  /** Null until the owner picks; the sheet then offers Recent or Everything by default. */
  mode: SelectionMode | null;
  pickedKeys: ReadonlySet<string> | null;
  openGroupKey: string | null;
  search: string;
  leaveOutNewProjects: boolean;
  sideSheet: SideSheet | null;
  run: RunState | null;
  /** Attempts started so far, so each gets its own number. */
  attempts: number;
  /** The last "Open a project" could not open it. */
  openFailed: boolean;
}

export interface SentConversation extends ConversationSelection {
  programId: string;
  title: string | null;
}

type ChoiceAction =
  | { type: "continue" }
  | { type: "back" }
  | {
      type: "mode";
      mode: SelectionMode;
      recentKeys: ReadonlyArray<string>;
      firstGroup: string | null;
    }
  | { type: "picked"; keys: ReadonlySet<string> }
  | { type: "toggleOpen"; key: string }
  | { type: "search"; value: string }
  | { type: "leaveOutNewProjects"; value: boolean }
  | { type: "sideSheet"; sheet: SideSheet | null }
  | { type: "openFailed"; value: boolean };

type RunAction =
  | { type: "runStarted"; attempt: number; total: number; newProjects: "create" | "skip" }
  | { type: "stopRequested"; attempt: number }
  | {
      type: "runItems";
      attempt: number;
      items: ReadonlyArray<ImportConversationResultItem>;
      done: number;
    }
  | { type: "runFinished"; attempt: number; items: ReadonlyArray<ImportConversationResultItem> }
  | {
      /** The connection dropped: what the Host had not answered may still come in. */
      type: "runLost";
      attempt: number;
      sent: ReadonlyArray<SentConversation>;
      message: string;
    }
  | {
      /** The Host refused the whole request: what it had not answered did not come in. */
      type: "runFailed";
      attempt: number;
      sent: ReadonlyArray<SentConversation>;
      message: string;
    };

export type FlowAction = { type: "reset" } | ChoiceAction | RunAction;

export const initialFlowState: FlowState = {
  step: "found",
  mode: null,
  pickedKeys: null,
  openGroupKey: null,
  search: "",
  leaveOutNewProjects: false,
  sideSheet: null,
  run: null,
  attempts: 0,
  openFailed: false,
};

const NEXT_STEP: Partial<Record<Step, Step>> = { found: "choose", choose: "check" };
const PREVIOUS_STEP: Partial<Record<Step, Step>> = { choose: "found", check: "choose" };
const RUN_ACTIONS = new Set<FlowAction["type"]>([
  "runStarted",
  "stopRequested",
  "runItems",
  "runFinished",
  "runLost",
  "runFailed",
]);

export function flowReducer(state: FlowState, action: FlowAction): FlowState {
  if (action.type === "reset") return initialFlowState;
  if (RUN_ACTIONS.has(action.type)) return runReducer(state, action as RunAction);
  return choiceReducer(state, action as ChoiceAction);
}

function choiceReducer(state: FlowState, action: ChoiceAction): FlowState {
  switch (action.type) {
    case "continue": {
      const next = NEXT_STEP[state.step];
      return next ? { ...state, step: next } : state;
    }
    case "back": {
      const previous = PREVIOUS_STEP[state.step];
      return previous ? { ...state, step: previous } : state;
    }
    case "mode":
      if (action.mode !== "pick" || state.pickedKeys !== null) {
        return { ...state, mode: action.mode };
      }
      // Let me pick starts from what Recent would bring in, with the first project open.
      return {
        ...state,
        mode: action.mode,
        pickedKeys: new Set(action.recentKeys),
        openGroupKey: action.firstGroup,
      };
    case "picked":
      return { ...state, pickedKeys: action.keys };
    case "toggleOpen":
      return { ...state, openGroupKey: state.openGroupKey === action.key ? null : action.key };
    case "search":
      return { ...state, search: action.value };
    case "leaveOutNewProjects":
      return { ...state, leaveOutNewProjects: action.value };
    case "sideSheet":
      return { ...state, sideSheet: action.sheet };
    case "openFailed":
      return { ...state, openFailed: action.value };
  }
}

function runReducer(state: FlowState, action: RunAction): FlowState {
  if (action.type === "runStarted") {
    // A second press while a run goes on, or a stale attempt, starts nothing.
    if (state.run?.running || action.attempt <= state.attempts) return state;
    return {
      ...state,
      step: "run",
      attempts: action.attempt,
      openFailed: false,
      run: {
        attempt: action.attempt,
        running: true,
        stopping: false,
        newProjects: action.newProjects,
        total: action.total,
        done: 0,
        results: state.run?.results ?? new Map(),
        lostBefore: state.run?.lostBefore ?? new Set(),
        failedBefore: endedWithoutThread(state.run),
        answered: new Set(),
      },
    };
  }
  // A late answer for an earlier attempt changes nothing.
  const run = state.run;
  if (!run || run.attempt !== action.attempt) return state;
  switch (action.type) {
    case "stopRequested":
      return run.running ? { ...state, run: { ...run, stopping: true } } : state;
    case "runItems":
      return {
        ...state,
        run: {
          ...run,
          done: Math.max(run.done, action.done),
          results: merge(run.results, action.items),
          answered: withKeys(run.answered, action.items),
        },
      };
    case "runFinished":
      return {
        ...state,
        run: {
          ...run,
          running: false,
          done: run.total,
          results: merge(run.results, action.items),
          answered: withKeys(run.answered, action.items),
        },
      };
    case "runLost":
      return {
        ...state,
        run: markUnanswered(run, action.sent, {
          reason: "connection_lost",
          message: action.message,
          lost: true,
        }),
      };
    case "runFailed":
      return {
        ...state,
        run: markUnanswered(run, action.sent, {
          reason: "import_failed",
          message: action.message,
          lost: false,
        }),
      };
  }
}

/** Conversations an attempt so far left with no thread, which a later answer may still explain. */
function endedWithoutThread(run: RunState | null): Set<string> {
  const keys = new Set(run?.failedBefore ?? []);
  for (const [key, item] of run?.results ?? []) {
    if (item.outcome !== "imported" && item.outcome !== "skipped" && !item.agentId) keys.add(key);
  }
  return keys;
}

/**
 * What the Host reported stands. Only conversations it had not answered for in
 * this attempt change: after a lost connection they are unknown, as the Host may
 * still be bringing them in; after a refusal they carry the Host's reason.
 */
function markUnanswered(
  run: RunState,
  sent: ReadonlyArray<SentConversation>,
  ending: { reason: "connection_lost" | "import_failed"; message: string; lost: boolean },
): RunState {
  const results = new Map(run.results);
  const lostBefore = new Set(run.lostBefore);
  for (const conversation of sent) {
    const key = getSessionKey(conversation);
    if (run.answered.has(key)) continue;
    results.set(key, {
      providerId: conversation.providerId,
      providerHandleId: conversation.providerHandleId,
      programId: conversation.programId,
      title: conversation.title,
      outcome: "failed",
      reason: ending.reason,
      message: ending.message,
    });
    if (ending.lost) lostBefore.add(key);
  }
  return { ...run, running: false, results, lostBefore };
}

function merge(
  results: ReadonlyMap<string, ImportConversationResultItem>,
  items: ReadonlyArray<ImportConversationResultItem>,
): Map<string, ImportConversationResultItem> {
  const next = new Map(results);
  for (const item of items) next.set(getSessionKey(item), item);
  return next;
}

function withKeys(
  keys: ReadonlySet<string>,
  items: ReadonlyArray<ImportConversationResultItem>,
): Set<string> {
  const next = new Set(keys);
  for (const item of items) next.add(getSessionKey(item));
  return next;
}
