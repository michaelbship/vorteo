import { create } from "zustand";

/** The question a notification tap asked to see, as its key in the global questions list. */
interface QuestionFocusState {
  requestedKey: string | null;
}

export const useQuestionFocusRequest = create<QuestionFocusState>(() => ({ requestedKey: null }));

export function globalQuestionKey(target: {
  serverId: string;
  agentId: string;
  questionId: string;
}): string {
  return `${target.serverId}:${target.agentId}:${target.questionId}`;
}

/** Opens All open questions on this question, from anywhere in the app. */
export function requestQuestionFocus(target: {
  serverId: string;
  agentId: string;
  questionId: string;
}): void {
  useQuestionFocusRequest.setState({ requestedKey: globalQuestionKey(target) });
}

export function clearQuestionFocusRequest(): void {
  useQuestionFocusRequest.setState({ requestedKey: null });
}
