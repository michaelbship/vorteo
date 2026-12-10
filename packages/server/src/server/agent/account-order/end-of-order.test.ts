import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccountOrderAfterLastChoice } from "@getpaseo/protocol/account-order";
import type { AgentQuestion, QuestionMutation } from "@getpaseo/protocol/agent-questions";
import { createTestLogger } from "../../test-fixtures/reconciliation-registries.js";
import { QuestionError } from "../questions/model.js";
import { EndOfOrderDecisions, type EndOfOrderPorts } from "./end-of-order.js";

const RESET = "2026-12-10T20:00:00.000Z";
const SPARE = {
  providerId: "claude-spare",
  label: "Spare",
  note: "Extra usage is on: this account may be billed per use.",
};

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "end-of-order-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function fakePorts(initialChoice: AccountOrderAfterLastChoice | null = "ask") {
  const asked: { agentId: string; mutation: QuestionMutation }[] = [];
  const closed: string[] = [];
  const journal: { agentId: string; text: string }[] = [];
  const moves: { agentId: string; provider: string; returnAfter: string | null }[] = [];
  const providers = new Map<string, string>();
  /** Threads the move rule no longer holds: their account reset, or they moved on their own. */
  const released = new Set<string>();
  /** Threads in a running turn: the daemon refuses to move them now. */
  const busy = new Set<string>();
  const openQuestions: Array<{ agentId: string; question: AgentQuestion }> = [];
  const questions = new Map<string, AgentQuestion>();
  const controls = { choice: initialChoice, now: Date.parse("2026-12-10T12:00:00.000Z") };
  const ports: EndOfOrderPorts = {
    paseoHome: home,
    logger: createTestLogger(),
    now: () => controls.now,
    readEndOfOrderChoice: async () => controls.choice,
    judge: async (agentId) => ({ held: !released.has(agentId), choices: [SPARE] }),
    readQuestion: async (_agentId, questionId) => questions.get(questionId) ?? null,
    ask: async (agentId, mutation) => {
      asked.push({ agentId, mutation });
    },
    closeAnswered: async (agentId) => {
      closed.push(agentId);
      return [];
    },
    journal: async (agentId, text) => {
      journal.push({ agentId, text });
    },
    currentProvider: async (agentId) => providers.get(agentId) ?? "claude",
    // As in the daemon: the thread is judged again first and moves only while still held.
    listOpenQuestions: async () => openQuestions,
    useAccount: async ({ agentId, provider, returnAfter }) => {
      if (released.has(agentId)) return "not-held";
      if (busy.has(agentId)) return "busy";
      moves.push({ agentId, provider, returnAfter });
      return "moved";
    },
  };
  return {
    ports,
    asked,
    closed,
    journal,
    moves,
    providers,
    released,
    busy,
    openQuestions,
    questions,
    controls,
  };
}

function useSpare(questionId: string) {
  return {
    questionId,
    answer: "Use Spare for these threads",
    answeredBy: "browser:test",
    optionIds: ["use:claude-spare"],
  };
}

function held(agentId: string, choices = [SPARE]) {
  return { agentId, provider: "claude", model: "claude-opus-4-6", earliestResetAt: RESET, choices };
}

test("ask me raises one shared question and applies a use answer to every held thread", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("a"));
  await decisions.noteWaiting(held("b"));
  await decisions.noteWaiting(held("b"));

  expect(fake.asked.map(({ mutation }) => mutation.operation)).toEqual(["ask", "update"]);
  const ask = fake.asked[0]!.mutation;
  expect(fake.asked.every(({ agentId }) => agentId === "a")).toBe(true);
  const update = fake.asked[1]!.mutation;
  expect(update.operation === "update" && update.why).toContain("2 threads are held");

  const answered = await decisions.answer("a", {
    questionId: ask.id,
    answer: "Use Spare for these threads",
    answeredBy: "browser:test",
    optionIds: ["use:claude-spare"],
  });
  expect(answered).toEqual([]);
  expect(fake.moves).toEqual([
    { agentId: "a", provider: "claude-spare", returnAfter: RESET },
    { agentId: "b", provider: "claude-spare", returnAfter: RESET },
  ]);
  // A retried answer finds the question closed: it is kept, and nothing moves again.
  expect(
    await decisions.answer("a", {
      questionId: ask.id,
      answer: "Use Spare for these threads",
      answeredBy: "browser:test",
      optionIds: ["use:claude-spare"],
    }),
  ).toEqual([]);
  expect(fake.moves).toHaveLength(2);
});

test("a wait answer journals in every held thread and asks nothing until the reset", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("a"));
  await decisions.noteWaiting(held("b"));
  const id = fake.asked[0]!.mutation.id;
  await decisions.answer("a", {
    questionId: id,
    answer: "Wait",
    answeredBy: "browser:test",
    optionIds: ["wait"],
  });
  expect(fake.moves).toEqual([]);
  const waits = fake.journal.filter(({ text }) => text.includes("owner chose to wait"));
  expect(waits.map(({ agentId }) => agentId)).toEqual(["a", "b"]);

  await decisions.noteWaiting(held("c"));
  expect(fake.asked).toHaveLength(2);
  expect(fake.journal.at(-1)).toMatchObject({ agentId: "c" });
  expect(fake.journal.at(-1)?.text).toContain("The owner chose to wait");
});

test("with wait for a reset no question is asked and each thread says why it waits", async () => {
  const fake = fakePorts("wait");
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("a"));
  await decisions.noteWaiting(held("a"));
  expect(fake.asked).toEqual([]);
  expect(fake.journal).toHaveLength(1);
  expect(fake.journal[0]?.text).toContain("end-of-order choice is to wait");
});

test("an answer that is not one of the offered options is refused and keeps the question open", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("a"));
  const id = fake.asked[0]!.mutation.id;
  await expect(
    decisions.answer("a", {
      questionId: id,
      answer: "Use Personal",
      answeredBy: "browser:test",
      optionIds: ["use:claude-personal"],
    }),
  ).rejects.toBeInstanceOf(QuestionError);
  expect(fake.closed).toEqual([]);
  await decisions.answer("a", {
    questionId: id,
    answer: "Wait",
    answeredBy: "browser:test",
    optionIds: ["wait"],
  });
  expect(fake.closed).toEqual(["a"]);
});

test("the open decision survives a daemon restart", async () => {
  const first = fakePorts();
  await new EndOfOrderDecisions(first.ports).noteWaiting(held("a"));
  const id = first.asked[0]!.mutation.id;

  const second = fakePorts();
  const restarted = new EndOfOrderDecisions(second.ports);
  await restarted.noteWaiting(held("b"));
  expect(second.asked.map(({ mutation }) => mutation.operation)).toEqual(["update"]);
  await restarted.answer("a", {
    questionId: id,
    answer: "Use Spare for these threads",
    answeredBy: "browser:test",
    optionIds: ["use:claude-spare"],
  });
  expect(second.moves.map(({ agentId }) => agentId)).toEqual(["a", "b"]);
});

test("a thread that moved before the verdict arrived is not held", async () => {
  const fake = fakePorts();
  fake.providers.set("a", "claude-studio");
  await new EndOfOrderDecisions(fake.ports).noteWaiting(held("a"));
  expect(fake.asked).toEqual([]);
  expect(fake.journal).toEqual([]);
});

test("a late answer moves nothing for threads whose account came back", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("a"));
  await decisions.noteWaiting(held("b"));
  const id = fake.asked[0]!.mutation.id;
  // Home resets and "a" continues there before the owner answers.
  fake.released.add("a");
  await decisions.answer("a", useSpare(id));
  expect(fake.moves.map(({ agentId }) => agentId)).toEqual(["b"]);
  expect(
    fake.journal.some(({ agentId, text }) => agentId === "a" && text.includes("could not")),
  ).toBe(false);
});

test("the question closes when the reset passes, and the next episode gets its own", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("a"));
  const first = fake.asked[0]!.mutation.id;

  fake.controls.now = Date.parse(RESET) + 60_000;
  await decisions.sweep();
  expect(fake.asked.at(-1)?.mutation).toEqual({ operation: "withdraw", id: first });

  const tomorrow = "2026-12-11T20:00:00.000Z";
  await decisions.noteWaiting({ ...held("c"), earliestResetAt: tomorrow });
  const second = fake.asked.at(-1)!.mutation;
  expect(second.operation).toBe("ask");
  expect(second.id).not.toBe(first);
  expect(second.operation === "ask" && second.why).toContain("1 thread is held");

  // An answer to yesterday's question moves nothing and says so.
  await decisions.answer("a", useSpare(first));
  expect(fake.moves).toEqual([]);
  expect(fake.journal.at(-1)?.text).toContain("already closed");
});

test("the question closes when no listed thread is held any more", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("a"));
  await decisions.noteWaiting(held("b"));
  const id = fake.asked[0]!.mutation.id;
  fake.released.add("a");
  await decisions.sweep();
  expect(fake.asked.at(-1)?.mutation).toMatchObject({ operation: "update", id });
  fake.released.add("b");
  await decisions.sweep();
  expect(fake.asked.at(-1)?.mutation).toEqual({ operation: "withdraw", id });
});

test("an answer after moves were turned off or set to wait moves nothing and says so", async () => {
  for (const choice of [null, "wait"] as const) {
    const fake = fakePorts();
    const decisions = new EndOfOrderDecisions(fake.ports);
    await decisions.noteWaiting(held("a"));
    const id = fake.asked[0]!.mutation.id;
    fake.controls.choice = choice;
    await decisions.answer("a", useSpare(id));
    expect(fake.moves).toEqual([]);
    expect(fake.closed).toEqual(["a"]);
    expect(fake.journal.at(-1)?.text).toContain("so nothing moved");
  }
});

test("a setting change closes the open question at the next sweep", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("a"));
  const id = fake.asked[0]!.mutation.id;
  fake.controls.choice = "wait";
  await decisions.sweep();
  expect(fake.asked.at(-1)?.mutation).toEqual({ operation: "withdraw", id });
});

test("wait with no reset reported asks nothing again until those threads are free", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting({ ...held("a"), earliestResetAt: null });
  const id = fake.asked[0]!.mutation.id;
  await decisions.answer("a", {
    questionId: id,
    answer: "Wait",
    answeredBy: "browser:test",
    optionIds: ["wait"],
  });
  // The next resume passes, a minute and an hour later, raise no new question.
  for (const later of [60_000, 3_600_000]) {
    fake.controls.now += later;
    await decisions.noteWaiting({ ...held("a"), earliestResetAt: null });
  }
  expect(fake.asked).toHaveLength(1);
  // Once "a" is no longer held, some account had room: the wait is over.
  fake.released.add("a");
  await decisions.sweep();
  await decisions.noteWaiting({ ...held("d"), earliestResetAt: null });
  expect(fake.asked).toHaveLength(2);
  expect(fake.asked[1]!.mutation.operation).toBe("ask");
});

test("an answer is recognised as this daemon's even when its decision file was lost", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("a"));
  const ask = fake.asked[0]!.mutation;
  if (ask.operation !== "ask") throw new Error("expected an ask");
  fake.questions.set(ask.id, {
    id: ask.id,
    question: ask.question,
    input: ask.input,
    status: "open",
  } as AgentQuestion);

  const otherHome = mkdtempSync(path.join(tmpdir(), "end-of-order-lost-"));
  try {
    const restarted = new EndOfOrderDecisions({ ...fake.ports, paseoHome: otherHome });
    expect(await restarted.answer("a", useSpare(ask.id))).toEqual([]);
    expect(fake.moves).toEqual([]);
    expect(fake.journal.at(-1)?.text).toContain("already closed");
    // A question this daemon never asked is left to the thread.
    expect(await restarted.answer("a", useSpare(randomUUID()))).toBeNull();
  } finally {
    rmSync(otherHome, { recursive: true, force: true });
  }
});

test("each paid or unmetered choice says why it is only a manual choice", async () => {
  const fake = fakePorts();
  await new EndOfOrderDecisions(fake.ports).noteWaiting(held("a"));
  const ask = fake.asked[0]!.mutation;
  if (ask.operation !== "ask" || ask.input?.kind !== "choice") throw new Error("expected a choice");
  expect(ask.input.options[1]).toMatchObject({
    id: "use:claude-spare",
    description: "Extra usage is on: this account may be billed per use.",
  });
});

test("a thread busy when the owner chose an account moves there later without a new question", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("a"));
  await decisions.noteWaiting(held("b"));
  const id = fake.asked[0]!.mutation.id;
  fake.busy.add("b");
  await decisions.answer("a", useSpare(id));
  expect(fake.moves.map(({ agentId }) => agentId)).toEqual(["a"]);
  expect(
    fake.journal.some(({ agentId, text }) => agentId === "b" && text.includes("could not")),
  ).toBe(false);

  // Its turn ends and it is still held: the owner's answer applies, and nothing is asked again.
  fake.busy.delete("b");
  const askedBefore = fake.asked.length;
  await decisions.noteWaiting(held("b"));
  expect(fake.moves.map(({ agentId }) => agentId)).toEqual(["a", "b"]);
  expect(fake.asked).toHaveLength(askedBefore);
});

test("the earlier answer ends with its episode", async () => {
  const fake = fakePorts();
  const decisions = new EndOfOrderDecisions(fake.ports);
  await decisions.noteWaiting(held("b"));
  const id = fake.asked[0]!.mutation.id;
  fake.busy.add("b");
  await decisions.answer("b", useSpare(id));
  fake.busy.delete("b");
  // After the reset, a held thread is a new episode: it is asked, not moved on the old answer.
  fake.controls.now = Date.parse(RESET) + 60_000;
  await decisions.noteWaiting({ ...held("b"), earliestResetAt: "2026-12-11T20:00:00.000Z" });
  expect(fake.moves).toEqual([]);
  expect(fake.asked.at(-1)?.mutation.operation).toBe("ask");
});

test("stop ends the sweep timer", async () => {
  vi.useFakeTimers();
  try {
    const decisions = new EndOfOrderDecisions(fakePorts().ports);
    const sweep = vi.spyOn(decisions, "sweep");
    decisions.startSweeping(60_000, () => undefined);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sweep).toHaveBeenCalledTimes(1);
    decisions.stop();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(sweep).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

test("an orphaned question from a lost decision file is withdrawn at start", async () => {
  const fake = fakePorts();
  await new EndOfOrderDecisions(fake.ports).noteWaiting(held("a"));
  const ask = fake.asked[0]!.mutation;
  if (ask.operation !== "ask") throw new Error("expected an ask");
  const question = { id: ask.id, question: ask.question, input: ask.input, status: "open" };
  fake.openQuestions.push({ agentId: "a", question: question as AgentQuestion });
  // Another thread's own question is left alone.
  fake.openQuestions.push({
    agentId: "x",
    question: { id: randomUUID(), question: "Which branch?", status: "open" } as AgentQuestion,
  });

  const otherHome = mkdtempSync(path.join(tmpdir(), "end-of-order-lost-"));
  try {
    const restarted = new EndOfOrderDecisions({ ...fake.ports, paseoHome: otherHome });
    await restarted.withdrawOrphans();
    expect(fake.asked.at(-1)?.mutation).toEqual({ operation: "withdraw", id: ask.id });
    expect(fake.asked.filter(({ mutation }) => mutation.operation === "withdraw")).toHaveLength(1);
  } finally {
    rmSync(otherHome, { recursive: true, force: true });
  }
});
