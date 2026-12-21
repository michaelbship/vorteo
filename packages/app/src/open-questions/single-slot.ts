import { usePanelStore } from "@/stores/panel-store";

/** Collapse the Global "All open questions" card in the sidebar. */
export function collapseGlobalOpenQuestions(): void {
  usePanelStore.getState().setSupportingCardExpanded("globalQuestions", false, "sidebar");
}

/**
 * Collapse the in-thread "This thread's questions" card in both sidebar (right-rail) and inline
 * (composer dock) layouts so responsive resizes never resurrect a stale open state.
 */
export function collapseThreadOpenQuestions(): void {
  const store = usePanelStore.getState();
  store.setSupportingCardExpanded("questions", false, "sidebar");
  store.setSupportingCardExpanded("questions", false, "inline");
}

/**
 * Desktop single-slot mutual exclusivity: whenever the in-thread question card expands on desktop,
 * collapse Global "All open questions" so never both slots are expanded simultaneously. Phone
 * layouts keep Home drawer and Thread screens independent.
 */
export function onThreadQuestionsExpanded({ isCompact }: { isCompact: boolean }): void {
  if (!isCompact) {
    collapseGlobalOpenQuestions();
  }
}

/**
 * Desktop single-slot mutual exclusivity: whenever Global "All open questions" is manually
 * expanded on desktop, collapse the in-thread question card so only one slot stays open.
 */
export function onGlobalQuestionsExpanded({ isCompact }: { isCompact: boolean }): void {
  if (!isCompact) {
    collapseThreadOpenQuestions();
  }
}

/**
 * Clicking "Go to thread" from Global "All open questions" (questions or approvals) immediately
 * collapses the Global card as navigation starts: on desktop the target thread's box will take
 * over, and on phone the Home drawer stays tidy when returning.
 */
export function onGoToThreadFromGlobal(): void {
  collapseGlobalOpenQuestions();
}
