import { createHash } from "node:crypto";
import type {
  AgentQuestion,
  QuestionMutation,
  QuestionOption,
} from "@getpaseo/protocol/agent-questions";

import { chosenOptionId } from "../../agent/lead-launch/model.js";
import { stepAt } from "../engine/decide.js";
import type {
  QuestionToAsk,
  RunDriver,
  RunPorts,
  StepToCheck,
  StepToStart,
  StepToStop,
} from "../engine/driver.js";
import { normalOutcomes } from "../graph/schema.js";
import type { RunStart, StepLink, Ticket, TroubleAnswer } from "../record/moves.js";

interface Target {
  run: RunStart;
  /** Stable across pages and replacements of one question. */
  key: string;
}

type Ask = Extract<QuestionMutation, { operation: "ask" }> & { id: string };

export interface QuestionHost {
  /** Read by ID, or find the latest page or replacement by the original key on recovery. */
  read(target: Target, id?: string): Promise<AgentQuestion | null>;
  ask(target: Target, mutation: Ask): Promise<AgentQuestion>;
  /** Without a key, withdraw every open question belonging to this run. */
  withdraw(run: RunStart, key?: string): Promise<void>;
  onChange(listener: (agentId: string, id: string) => Promise<void>): () => void;
}

interface OwnerOptions {
  host: QuestionHost;
  loadGraph: RunPorts["loadGraph"];
  report: Pick<RunDriver, "answer" | "finish" | "stop">;
  onProblem(runId: string, error: unknown): void;
}

interface Choice extends QuestionOption {
  answer: TroubleAnswer | string;
}

interface Prompt extends Target {
  question: string;
  why: string;
  choices: Choice[];
  place: string;
  ticket: Ticket | null;
}

function questionId(...parts: (string | number)[]) {
  const hex = createHash("sha256")
    .update(JSON.stringify(["run-question", ...parts]))
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function stepKey({ runId }: RunStart, ticket: Ticket) {
  return questionId(runId, "step", ticket.place, ticket.try, ticket.attempt);
}

function troubleChoices({ options, paths }: QuestionToAsk) {
  const choices: Choice[] = [];
  for (const choice of options) {
    switch (choice) {
      case "redo":
        choices.push({ id: choice, label: "Try this step again", answer: { choice } });
        break;
      case "carry-on":
        if (!paths.length)
          choices.push({
            id: choice,
            label: "Continue to the next step",
            answer: { choice, path: null },
          });
        paths.forEach((path, i) =>
          choices.push({
            id: `path-${i}`,
            label: `Continue with “${path}”`,
            answer: { choice, path },
          }),
        );
        break;
      case "more-tries":
        choices.push({ id: choice, label: "Allow 2 more tries", answer: { choice, added: 2 } });
        break;
      case "skip-side":
        choices.push({
          id: choice,
          label: "Skip this part",
          description: "Let the other parts continue.",
          answer: { choice },
        });
        break;
    }
  }
  return choices;
}

function stepPrompt({ run, step, ticket }: StepToStart | StepToCheck): Prompt {
  if (step.doer.by !== "you") throw new TypeError("Expected a step for the owner.");
  const brief = step.brief.trim();
  const title = `What should happen at “${step.name}”?`;
  const short = brief && brief.length <= 500 && !brief.includes("\n");
  const question = short ? brief : title;
  const why =
    short || !brief ? `Your answer decides how “${step.name}” continues.` : brief.slice(0, 2000);
  const choices = normalOutcomes(step).map((outcome, i) => ({
    id: `outcome-${i}`,
    label: `Choose “${outcome}”`,
    answer: outcome,
  }));
  return { run, key: stepKey(run, ticket), ticket, place: ticket.place, question, why, choices };
}

const STOP = { id: "stop", label: "Stop the run", description: "End the whole run here." };
const MORE = { id: "more", label: "Show more choices" };
const MAX_REPLACEMENTS = 5;

function pageOf(prompt: Prompt, offset: number, id: string): Ask {
  const remaining = prompt.choices.length - offset;
  const count = remaining > 5 ? 4 : remaining;
  const page = prompt.choices.slice(offset, offset + count);
  const options: QuestionOption[] = page.map(({ answer: _, ...option }) => option);
  if (remaining > 5) options.push(MORE);
  options.push(STOP);
  const first = options[0]!;
  return {
    operation: "ask",
    id,
    audience: "owner",
    question: prompt.question,
    why: prompt.why,
    input: { kind: "choice", allowOther: false, options },
    recommendedDefault: first.label,
    recommendedOptionIds: [first.id],
  };
}

function pagePosition(prompt: Prompt, saved: AgentQuestion | null) {
  const { key } = prompt;
  if (!saved || saved.id === key) return { offset: 0, replacements: 0 };
  const first = saved.input?.kind === "choice" ? saved.input.options[0]?.id : undefined;
  const offset = prompt.choices.findIndex((choice) => choice.id === first);
  for (let replacements = 0; replacements <= MAX_REPLACEMENTS; replacements++) {
    if (offset >= 0 && questionId(key, offset, replacements) === saved.id) {
      return { offset, replacements };
    }
  }
  throw new Error("The saved question no longer matches this run.");
}

export function createOwnerQuestions({ host, loadGraph, report, onProblem }: OwnerOptions) {
  const watching = new Map<string, Prompt>();
  const delivered = new Map<string, string>();
  const pending = new Map<string, Promise<void>>();
  let closed = false;

  // An answer can arrive between saving the question and returning from ask.
  function inTurn<T>(run: RunStart, work: () => Promise<T>) {
    const { runId } = run;
    const previous = pending.get(runId) ?? Promise.resolve();
    const result = previous.then(work);
    const tail = result.then(
      () => undefined,
      (error) => onProblem(runId, error),
    );
    pending.set(runId, tail);
    void tail.then(() => {
      if (pending.get(runId) === tail) pending.delete(runId);
      return undefined;
    });
    return result;
  }

  async function deliver(prompt: Prompt, selected: string, note: string) {
    if (selected === STOP.id) return report.stop(prompt.run.runId);
    const choice = prompt.choices.find((item) => item.id === selected);
    if (!choice) throw new Error("This answer does not match a choice for this step.");
    const {
      run: { runId },
      ticket,
      place,
    } = prompt;
    if (typeof choice.answer !== "string") {
      const verdict = await report.answer(runId, place, choice.answer);
      if (verdict.kind === "refused") onProblem(runId, new Error(verdict.reason));
      return;
    }
    if (!ticket) throw new Error("The question has no step.");
    const result = { summary: note, values: {}, commit: null, attachments: [] };
    const verdict = await report.finish(runId, { ticket, outcome: choice.answer, result });
    if (verdict.kind === "refused") onProblem(runId, new Error(verdict.reason));
  }

  async function show(prompt: Prompt, changedId?: string): Promise<string> {
    const { run, key } = prompt;
    if (closed || delivered.has(key)) return key;
    // Earlier pages may have aged out of the thread's limited history.
    let saved = await host.read(prompt, changedId);
    let { offset, replacements } = pagePosition(prompt, saved);
    for (;;) {
      if (replacements > MAX_REPLACEMENTS)
        throw new Error(
          "The question was withdrawn too many times. The run still needs an answer.",
        );
      const initial = offset === 0 && replacements === 0;
      const id = initial ? key : questionId(key, offset, replacements);
      if (closed) return id;
      watching.set(id, prompt);
      // Recheck an open question after subscribing, in case the answer raced the first read.
      if (saved?.status === "open" && !changedId) saved = await host.read(prompt, id);
      saved ??= await host.ask(prompt, pageOf(prompt, offset, id));
      if (saved.status === "open" || closed) return id;
      watching.delete(id);
      if (saved.status === "withdrawn") {
        replacements++;
        saved = null;
        continue;
      }
      const selected = chosenOptionId(saved, {
        answer: saved.answer ?? "",
        optionIds: saved.answerOptionIds,
        source: saved.answerSource,
      });
      if (selected === MORE.id) {
        offset += 4;
        saved = null;
        continue;
      }
      await deliver(prompt, selected, saved.answerNote ?? "");
      delivered.set(key, run.runId);
      return id;
    }
  }

  const unsubscribe = host.onChange(async (agentId, id) => {
    const prompt = watching.get(id);
    if (!prompt || prompt.run.startedBy.agentId !== agentId) return;
    await inTurn(prompt.run, async () => {
      if (watching.get(id) === prompt) await show(prompt, id);
    }).catch(() => {
      /* inTurn has reported the failure. */
    });
  });

  async function askYou(input: QuestionToAsk) {
    const { run, askedN, place, outcome } = input;
    await inTurn(run, async () => {
      const graph = await loadGraph(run.graph.id, run.graph.version);
      const step = stepAt(graph, place);
      const name = step ? `“${step.name}”` : `“${graph.name}”`;
      const why =
        outcome === "out of tries" ? "The run has used all its tries." : `${name} ${outcome}.`;
      const question = `What should happen next in “${graph.name}”?`;
      await show({
        run,
        key: questionId(run.runId, "trouble", askedN),
        question,
        why,
        choices: troubleChoices(input),
        place,
        ticket: null,
      });
    });
  }

  function start(input: StepToStart): Promise<StepLink> {
    return inTurn(input.run, async () => {
      const id = await show(stepPrompt(input));
      return { kind: "question" as const, questionId: id };
    });
  }

  async function check(input: StepToCheck) {
    await inTurn(input.run, () => show(stepPrompt(input)));
  }

  function withdraw(run: RunStart, key?: string) {
    return inTurn(run, async () => {
      for (const [id, prompt] of watching) {
        if (prompt.run.runId === run.runId && (!key || prompt.key === key)) watching.delete(id);
      }
      for (const [answered, runId] of delivered) {
        if (runId === run.runId && (!key || answered === key)) delivered.delete(answered);
      }
      await host.withdraw(run, key);
    });
  }

  async function close() {
    closed = true;
    unsubscribe();
    watching.clear();
    delivered.clear();
    await Promise.all(pending.values());
  }

  return {
    start,
    check,
    askYou,
    close,
    stop: ({ run, ticket }: StepToStop) => withdraw(run, stepKey(run, ticket)),
    runEnded: (run: RunStart) => withdraw(run),
  };
}
