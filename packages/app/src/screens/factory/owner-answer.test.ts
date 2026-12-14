import { expect, test, vi } from "vitest";
import {
  loadFactoryOwnerStatus,
  StaleFactoryOwnerAnswer,
  submitFactoryOwnerAnswer,
} from "./owner-answer";

const question = {
  id: "actual-escalation",
  question: "Should Factory resume?",
  options: ["Resume Factory work"],
};
const status = {
  projectId: "project-a",
  revision: 42,
  escalations: [question],
  revisionBound: true,
};
const answer = {
  projectId: status.projectId,
  escalationId: question.id,
  expectedRevision: status.revision,
  decision: question.options[0],
};

test("sends the exact current operational answer through installation owner ingress", async () => {
  const request = vi.fn(async () => ({ output: { applied: true } }));
  await submitFactoryOwnerAnswer(status, answer, request);
  expect(request).toHaveBeenCalledExactlyOnceWith("factory/lean", "", {
    method: "factory.lean.answer",
    input: answer,
  });
});

test("requires revision-aware readiness and refuses a changed target or choice locally", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({
      readiness: { ownerActions: true },
    });
  const oldDaemon = await loadFactoryOwnerStatus(invoke, status.projectId);
  expect(oldDaemon.revisionBound).toBe(false);
  const request = vi.fn();
  await expect(submitFactoryOwnerAnswer(oldDaemon, answer, request)).rejects.toThrow("unavailable");
  for (const change of [
    { expectedRevision: 41 },
    { projectId: "different-project" },
    { escalationId: "generic-question-id" },
  ]) {
    await expect(
      submitFactoryOwnerAnswer(status, { ...answer, ...change }, request),
    ).rejects.toBeInstanceOf(StaleFactoryOwnerAnswer);
  }
  await expect(
    submitFactoryOwnerAnswer(status, { ...answer, decision: "1" }, request),
  ).rejects.toThrow("valid Factory answer");
  expect(request).not.toHaveBeenCalled();
});

test("preserves original free text and surfaces an ingress stale refusal without retry", async () => {
  const decision = "Pause until the issue is clarified.  ";
  const request = vi.fn(async () => ({
    output: { refused: "Revision changed", code: "stale_revision", revision: 43 },
  }));
  await expect(
    submitFactoryOwnerAnswer(
      { ...status, escalations: [{ ...question, options: [] }] },
      { ...answer, decision },
      request,
    ),
  ).rejects.toBeInstanceOf(StaleFactoryOwnerAnswer);
  expect(request).toHaveBeenCalledExactlyOnceWith("factory/lean", "", {
    method: "factory.lean.answer",
    input: { ...answer, decision },
  });
});

test("keeps a content-bound answer across activity writes and supports an older coordinator", async () => {
  const answerBinding = "a".repeat(64);
  const latest = {
    ...status,
    revision: status.revision + 1,
    escalations: [{ ...question, answerBinding }],
  };
  const boundAnswer = { ...answer, expectedAnswerBinding: answerBinding };
  const request = vi.fn(
    async (path: string): Promise<unknown> =>
      path === "session"
        ? { authenticated: true, factoryLeanAnswerBinding: true }
        : { output: { applied: true } },
  );
  await submitFactoryOwnerAnswer(latest, boundAnswer, request);
  expect(request).toHaveBeenLastCalledWith("factory/lean", "", {
    method: "factory.lean.answer",
    input: { ...boundAnswer, expectedRevision: latest.revision },
  });
  request.mockResolvedValueOnce({ authenticated: true });
  await submitFactoryOwnerAnswer(latest, boundAnswer, request);
  expect(request).toHaveBeenLastCalledWith("factory/lean", "", {
    method: "factory.lean.answer",
    input: { ...answer, expectedRevision: latest.revision },
  });
  request.mockClear();
  await expect(
    submitFactoryOwnerAnswer(
      { ...latest, escalations: [{ ...question, answerBinding: "b".repeat(64) }] },
      boundAnswer,
      request,
    ),
  ).rejects.toBeInstanceOf(StaleFactoryOwnerAnswer);
  expect(request).not.toHaveBeenCalled();
});
