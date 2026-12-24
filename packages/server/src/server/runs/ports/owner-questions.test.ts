import { expect, it } from "vitest";
import { QuestionMutationSchema, type AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { mutateQuestions, answerQuestion } from "../../agent/questions/model.js";
import type { QuestionToAsk, StepToStart } from "../engine/driver.js";
import type { FinishCall } from "../engine/decide.js";
import { graphSchema } from "../graph/schema.js";
import type { RunStart, TroubleAnswer } from "../record/moves.js";
import { createOwnerQuestions, type QuestionHost } from "./owner-questions.js";

const now = "2026-12-23T12:00:00.000Z";
const run: RunStart = {
  format: 1,
  runId: "run-1",
  directory: "/work",
  startedAt: now,
  request: "Review the change",
  fromCommit: null,
  startedBy: { agentId: "starter" },
  inner: null,
  graph: { id: "review", version: 1 },
  spendingLimitTokens: null,
};
const start: StepToStart = {
  run,
  ticket: { place: "0", try: 1, attempt: 1 },
  step: {
    kind: "step",
    name: "Review",
    brief: "Should this change go ahead?",
    doer: { by: "you" },
    outcomes: ["Approve", "Revise"],
    again: [],
    gives: [],
    timeLimitMinutes: null,
  },
  given: { lastResults: [], sidesWithout: [], againResult: null, values: {}, outcomes: [] },
};
const graph = graphSchema.parse({
  format: 1,
  ...run.graph,
  name: "Review",
  items: [start.step],
  spendingLimitTokens: null,
});
const trouble: QuestionToAsk = {
  run,
  askedN: 3,
  place: "0",
  outcome: "failed",
  options: ["redo", "carry-on"],
  paths: [],
};

function setup(refusal?: string) {
  let questions: AgentQuestion[] = [];
  let changed: Parameters<QuestionHost["onChange"]>[0] | undefined;
  const answers: TroubleAnswer[] = [];
  const finishes: FinishCall[] = [];
  const stops: string[] = [];
  const problems: unknown[] = [];
  const host: QuestionHost = {
    async read(target, id) {
      expect(target.run.startedBy.agentId).toBe("starter");
      if (!id) return questions.findLast((q) => q.askedBy === target.key) ?? null;
      return questions.find((q) => q.id === id) ?? null;
    },
    async ask(target, mutation) {
      const context = {
        now,
        askedBy: target.key,
        taskIds: new Set<string>(),
        routing: { audience: "owner" as const },
      };
      questions = mutateQuestions(questions, QuestionMutationSchema.parse(mutation), context);
      return questions.find((q) => q.id === mutation.id)!;
    },
    async withdraw(_run, key) {
      for (const q of questions) {
        if (q.status === "open" && (!key || q.askedBy === key)) withdraw(q);
      }
    },
    onChange(listener) {
      changed = listener;
      return () => {
        changed = undefined;
      };
    },
  };
  function withdraw(q: AgentQuestion) {
    questions = mutateQuestions(
      questions,
      { operation: "withdraw", id: q.id },
      { now, askedBy: "starter", taskIds: new Set() },
    );
  }
  function port() {
    return createOwnerQuestions({
      host,
      loadGraph: async () => graph,
      onProblem: (_id, error) => problems.push(error),
      report: {
        async answer(_id, _place, answer) {
          if (refusal) return { kind: "refused", reason: refusal };
          answers.push(answer);
          return { kind: "accepted" };
        },
        async finish(_id, call) {
          finishes.push(call);
          return { kind: "accepted", body: { move: "finished", ...call } };
        },
        async stop(id) {
          stops.push(id);
        },
      },
    });
  }
  function current() {
    return questions[questions.length - 1]!;
  }
  async function choose(id: string, byLabel = false) {
    const q = current();
    if (q.input?.kind !== "choice") throw new Error("Expected choices");
    const option = q.input.options.find((o) => o.id === id)!;
    questions = answerQuestion(questions, {
      questionId: q.id,
      answer: option.label,
      now,
      answeredBy: "owner",
      optionIds: byLabel ? undefined : [id],
      note: "Looks good.",
    }).questions;
    await changed?.("starter", q.id);
  }
  return {
    port,
    current,
    choose,
    withdraw,
    list: () => questions,
    answers,
    finishes,
    stops,
    problems,
  };
}

it("reuses a question across repeated asks", async () => {
  const env = setup();
  const port = env.port();
  await Promise.all([port.askYou(trouble), port.askYou(trouble)]);
  expect(env.list()).toHaveLength(1);
  expect(env.current().input).toMatchObject({ kind: "choice", allowOther: false });
});

it.each([
  { option: "redo", answer: { choice: "redo" } },
  { option: "carry-on", answer: { choice: "carry-on", path: null } },
  { option: "more-tries", answer: { choice: "more-tries", added: 2 } },
  { option: "skip-side", answer: { choice: "skip-side" } },
] as const)("delivers $option to the driver", async ({ option, answer }) => {
  const env = setup();
  await env.port().askYou({ ...trouble, options: [option] });
  await env.choose(option, option === "redo");
  expect(env.answers).toEqual([answer]);
});

it("keeps every path available when one question cannot fit them all", async () => {
  const env = setup();
  await env.port().askYou({ ...trouble, paths: ["one", "two", "three", "four", "five", "six"] });
  await env.choose("more");
  await env.choose("path-5");
  expect(env.answers).toEqual([{ choice: "carry-on", path: "six" }]);
});

it("stops the run instead of reporting a step result", async () => {
  const env = setup();
  await env.port().askYou(trouble);
  await env.choose("stop");
  expect(env.stops).toEqual([run.runId]);
  expect(env.answers).toEqual([]);
});

it("delivers a decision made while the daemon was down when checking the step", async () => {
  const env = setup();
  const port = env.port();
  const link = await port.start(start);
  await port.close();
  await env.choose("outcome-1");
  expect(env.finishes).toEqual([]);
  await env.port().check({ ...start, link });
  expect(env.finishes).toEqual([
    {
      ticket: start.ticket,
      outcome: "Revise",
      result: { summary: "Looks good.", values: {}, commit: null, attachments: [] },
    },
  ]);
});

it("recovers an answered trouble question on replay", async () => {
  const env = setup();
  const port = env.port();
  await port.askYou(trouble);
  await port.close();
  await env.choose("redo");
  await env.port().askYou(trouble);
  expect(env.answers).toEqual([{ choice: "redo" }]);
});

it("replaces a withdrawn question and finishes the step from the new answer", async () => {
  const env = setup();
  const port = env.port();
  const link = await port.start(start);
  const first = env.current();
  expect(link).toEqual({ kind: "question", questionId: first.id });
  env.withdraw(first);
  await port.check({ ...start, link });
  expect(env.current().id).not.toBe(first.id);
  await port.close();
  env.list().shift();
  await env.choose("outcome-0", true);
  await env.port().check({ ...start, link });
  expect(env.finishes.map((call) => call.outcome)).toEqual(["Approve"]);
});

it("withdraws one stopped step and cleans up the remaining questions after restart", async () => {
  const env = setup();
  const port = env.port();
  const link = await port.start(start);
  await port.askYou(trouble);
  await port.stop({ ...start, link, why: "stop-others" });
  expect(env.list().map((q) => q.status)).toEqual(["withdrawn", "open"]);
  await port.close();
  await env.port().runEnded(run);
  expect(env.current().status).toBe("withdrawn");
});

it("reports a refused answer instead of silently dropping it", async () => {
  const env = setup("This step already ended.");
  await env.port().askYou(trouble);
  await env.choose("redo");
  expect(env.problems).toEqual([new Error("This step already ended.")]);
});
