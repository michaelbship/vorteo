import { expect, test } from "vitest";
import { AgentQuestionSchema, questionFingerprint } from "./agent-questions.js";

test("a question's fingerprint survives storage and the wire, whatever the key order", () => {
  const stored = AgentQuestionSchema.parse({
    id: "11111111-1111-4111-8111-111111111111",
    question: "Which layout?",
    why: "Both work.",
    recommendedDefault: "Left",
    askedAt: "2026-12-19T10:00:00.000Z",
    askedBy: "thread-a",
    status: "open",
    input: {
      kind: "choice",
      options: [
        { id: "left", label: "Left", media: [{ id: "abcdefghijklmnop", caption: "A" }] },
        { id: "right", label: "Right" },
      ],
    },
    recommendedOptionIds: ["left"],
  });
  // Built in another order and never parsed, as a daemon builder might produce it.
  const reordered = JSON.parse(
    JSON.stringify({
      ...stored,
      input: {
        options: [
          { media: [{ caption: "A", id: "abcdefghijklmnop" }], label: "Left", id: "left" },
          { label: "Right", id: "right" },
        ],
        kind: "choice",
      },
    }),
  ) as typeof stored;
  expect(questionFingerprint(reordered)).toBe(questionFingerprint(stored));
  expect(questionFingerprint({ ...stored, question: "Which colour?" })).not.toBe(
    questionFingerprint(stored),
  );
});
