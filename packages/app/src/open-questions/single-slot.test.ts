import { beforeEach, expect, test } from "vitest";
import { usePanelStore } from "@/stores/panel-store";
import { SUPPORTING_CARD_DEFAULTS } from "@/stores/panel-store/state";
import {
  collapseThreadOpenQuestions,
  onGlobalQuestionsExpanded,
  onGoToThreadFromGlobal,
  onThreadQuestionsExpanded,
} from "./single-slot";

function readState() {
  const state = usePanelStore.getState();
  return {
    globalQuestions:
      state.supportingCardExpanded.globalQuestions ?? SUPPORTING_CARD_DEFAULTS.globalQuestions,
    threadSidebar: state.supportingCardExpanded.questions ?? SUPPORTING_CARD_DEFAULTS.questions,
    threadInline: state.inlineCardExpanded.questions ?? SUPPORTING_CARD_DEFAULTS.questions,
  };
}

beforeEach(() => {
  usePanelStore.setState({
    supportingCardExpanded: { globalQuestions: true, questions: true },
    inlineCardExpanded: { questions: true },
  });
});

test("onGoToThreadFromGlobal immediately collapses Global All open questions", () => {
  expect(readState().globalQuestions).toBe(true);
  onGoToThreadFromGlobal();
  expect(readState().globalQuestions).toBe(false);
});

test("desktop enforces strictly one expanded Open Questions slot at a time (Global vs Thread)", () => {
  // Expanding in-thread questions on desktop collapses Global.
  onThreadQuestionsExpanded({ isCompact: false });
  expect(readState()).toEqual({
    globalQuestions: false,
    threadSidebar: true,
    threadInline: true,
  });

  // Expanding Global on desktop collapses both sidebar and inline thread question slots.
  usePanelStore.getState().setSupportingCardExpanded("globalQuestions", true, "sidebar");
  onGlobalQuestionsExpanded({ isCompact: false });
  expect(readState()).toEqual({
    globalQuestions: true,
    threadSidebar: false,
    threadInline: false,
  });

  // Clicking Go to thread from Global collapses Global so the target thread's box takes over.
  onGoToThreadFromGlobal();
  usePanelStore.getState().setSupportingCardExpanded("questions", true, "sidebar");
  onThreadQuestionsExpanded({ isCompact: false });
  expect(readState()).toEqual({
    globalQuestions: false,
    threadSidebar: true,
    threadInline: false,
  });

  // Auto-minimizing on 0 open questions collapses both sidebar and inline slots cleanly.
  collapseThreadOpenQuestions();
  expect(readState()).toEqual({
    globalQuestions: false,
    threadSidebar: false,
    threadInline: false,
  });
});

test("phone keeps Global and Thread disclosure independent except Go to thread collapsing Global", () => {
  onThreadQuestionsExpanded({ isCompact: true });
  expect(readState().globalQuestions).toBe(true);

  onGlobalQuestionsExpanded({ isCompact: true });
  expect(readState().threadSidebar).toBe(true);
  expect(readState().threadInline).toBe(true);

  // Tapping Go to thread still collapses Global so Home stays tidy on return.
  onGoToThreadFromGlobal();
  expect(readState().globalQuestions).toBe(false);
  expect(readState().threadInline).toBe(true);
});

test("desktop Next question pill keeps Global collapsed while opening the target thread question box", () => {
  // Start on desktop with Global collapsed and no thread box open.
  usePanelStore.setState({
    supportingCardExpanded: { globalQuestions: false, questions: false },
    inlineCardExpanded: { questions: false },
  });

  // 1-click Next pill calls onGoToThreadFromGlobal, navigates, and target thread auto-expands.
  onGoToThreadFromGlobal();
  usePanelStore.getState().setSupportingCardExpanded("questions", true, "sidebar");
  onThreadQuestionsExpanded({ isCompact: false });

  expect(readState()).toEqual({
    globalQuestions: false,
    threadSidebar: true,
    threadInline: false,
  });
});
