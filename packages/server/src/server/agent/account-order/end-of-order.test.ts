import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AccountOrderAfterLastChoice } from "@getpaseo/protocol/account-order";
import type { QuestionMutation } from "@getpaseo/protocol/agent-questions";
import { createTestLogger } from "../../test-fixtures/reconciliation-registries.js";
import { QuestionError } from "../questions/model.js";
import { EndOfOrderDecisions, type EndOfOrderPorts } from "./end-of-order.js";

const RESET = "2026-12-10T20:00:00.000Z";
const SPARE = { providerId: "claude-spare", label: "Spare" };

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "end-of-order-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function fakePorts(choice: AccountOrderAfterLastChoice | null = "ask") {
  const asked: { agentId: string; mutation: QuestionMutation }[] = [];
  const closed: string[] = [];
  const journal: { agentId: string; text: string }[] = [];
  const moves: { agentId: string; provider: string; returnAfter: string | null }[] = [];
  const providers = new Map<string, string>();
  const ports: EndOfOrderPorts = {
    paseoHome: home,
    logger: createTestLogger(),
    now: () => Date.parse("2026-12-10T12:00:00.000Z"),
    readEndOfOrderChoice: async () => choice,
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
    useAccount: async ({ agentId, provider, returnAfter }) => {
      moves.push({ agentId, provider, returnAfter });
      return true;
    },
  };
  return { ports, asked, closed, journal, moves, providers };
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
  // A retried answer finds no open decision and is left to the thread.
  expect(
    await decisions.answer("a", {
      questionId: ask.id,
      answer: "Use Spare for these threads",
      answeredBy: "browser:test",
      optionIds: ["use:claude-spare"],
    }),
  ).toBeNull();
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
