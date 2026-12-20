import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { afterEach, expect, test } from "vitest";
import { clearQuestionDraftAttachments, questionDraftKey, useQuestionDraftStore } from "./drafts";

function question(overrides: Partial<AgentQuestion>): AgentQuestion {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    question: "Which layout?",
    why: "Both work.",
    recommendedDefault: "Left",
    askedAt: "2026-12-19T10:00:00.000Z",
    askedBy: "thread-a",
    status: "open",
    ...overrides,
  };
}

afterEach(() => useQuestionDraftStore.setState({ drafts: {} }));

test("a question id reused on another thread or host never shares a draft", () => {
  const onA = question({});
  const onB = question({ askedBy: "thread-b", askedAt: "2026-12-19T10:05:00.000Z" });
  const keyA = questionDraftKey("host-1", onA);
  expect(questionDraftKey("host-1", onB)).not.toBe(keyA);
  expect(questionDraftKey("host-2", onA)).not.toBe(keyA);
  expect(questionDraftKey("host-1", { ...onA })).toBe(keyA);

  // Clearing B's photos leaves A's draft alone.
  useQuestionDraftStore.getState().update(keyA, (draft) => ({ ...draft, selected: ["kept"] }));
  clearQuestionDraftAttachments(questionDraftKey("host-1", onB));
  expect(useQuestionDraftStore.getState().drafts[keyA]?.selected).toEqual(["kept"]);
});

test("a rewritten question starts a fresh draft, so a selection never carries over to new wording", () => {
  const shown = question({ question: "Keep the drafts?" });
  const rewritten = { ...shown, question: "Remove the drafts?" };
  expect(questionDraftKey("host-1", rewritten)).not.toBe(questionDraftKey("host-1", shown));
});
