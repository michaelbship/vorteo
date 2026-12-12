import { create } from "zustand";

/**
 * Tracks which open questions are currently visible inline in a thread's conversation stream.
 * Used ONLY by the bottom-docked ("inline") OpenQuestionsCard to avoid showing the exact same
 * question twice back-to-back above and below the stream tail. Sidebar cards (left & right)
 * ignore this store and always show every open question.
 */
interface InlineQuestionVisibilityState {
  byThread: Record<string, ReadonlySet<string>>;
  setVisible: (threadKey: string, questionId: string, visible: boolean) => void;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const hideTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function inlineVisibilityThreadKey(serverId: string, agentId: string): string {
  return `${serverId}\n${agentId}`;
}

export const useInlineQuestionVisibilityStore = create<InlineQuestionVisibilityState>((set) => ({
  byThread: {},
  setVisible: (threadKey, questionId, visible) => {
    const timerKey = `${threadKey}\n${questionId}`;
    const existingTimer = hideTimers.get(timerKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
      hideTimers.delete(timerKey);
    }
    const apply = (nextVisible: boolean) => {
      set((state) => {
        const current = state.byThread[threadKey] ?? EMPTY_SET;
        if (current.has(questionId) === nextVisible) return state;
        const next = new Set(current);
        if (nextVisible) next.add(questionId);
        else next.delete(questionId);
        const byThread = { ...state.byThread };
        if (next.size === 0) delete byThread[threadKey];
        else byThread[threadKey] = next;
        return { byThread };
      });
    };
    if (visible) {
      apply(true);
    } else {
      // Short hysteresis avoids flickering at the exact scroll viewport boundary.
      const timer = setTimeout(() => {
        hideTimers.delete(timerKey);
        apply(false);
      }, 120);
      hideTimers.set(timerKey, timer);
    }
  },
}));

export function useVisibleInlineQuestionIds(
  serverId: string,
  agentId: string,
): ReadonlySet<string> {
  const key = inlineVisibilityThreadKey(serverId, agentId);
  return useInlineQuestionVisibilityStore((state) => state.byThread[key] ?? EMPTY_SET);
}
