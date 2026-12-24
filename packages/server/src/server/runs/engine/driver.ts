import type { GraphStep, SavedGraph } from "../graph/schema.js";
import type { Move, MoveBody, RunStart, StepLink, Ticket, TroubleAnswer } from "../record/moves.js";
import type { RunRecord, RunRecordStore } from "../record/store.js";
import {
  decide,
  judgeFinish,
  stepAt,
  type Action,
  type Decision,
  type FinishCall,
  type FinishVerdict,
  type StepGiven,
  type TroubleOption,
} from "./decide.js";

/**
 * Carries out what `decide` says is due. Every move is written to the record, and on disk, before
 * anything outside the record happens. A crash between the two leaves a move with no effect, and
 * `recover` makes that effect again. So every port must be safe to call twice with the same ticket.
 */

export interface StepToStart {
  run: RunStart;
  ticket: Ticket;
  step: GraphStep;
  given: StepGiven;
}

export type StopReason = "stop" | "stop-others" | "timed out";

/**
 * The ticket is already closed in the record. A command that changes something outside the
 * worktree is never cut off half way (rule K3): the port lets it end and drops its result.
 */
export interface StepToStop {
  run: RunStart;
  ticket: Ticket;
  step: GraphStep | null;
  /** Null when the step was never tied to anything, or the tie was not written down in time. */
  link: StepLink | null;
  why: StopReason;
}

export interface QuestionToAsk {
  run: RunStart;
  /** The number of the move that asked. With the run, it names this question and no other. */
  askedN: number;
  place: string;
  outcome: string;
  options: TroubleOption[];
  paths: string[];
}

export interface StepToCheck {
  run: RunStart;
  ticket: Ticket;
  step: GraphStep;
  given: StepGiven;
  link: StepLink;
}

/** The outside of a run: threads, commands, questions and saved graphs. */
export interface RunPorts {
  loadGraph(id: string, version: number): Promise<SavedGraph>;
  /** Begins the step. Called again with the same ticket after a crash, and must not begin it twice. */
  startStep(start: StepToStart): Promise<StepLink>;
  stopStep(stop: StepToStop): Promise<void>;
  askYou(question: QuestionToAsk): Promise<void>;
  /** After a restart: a step that was at work. The port looks at it and gets it going again. */
  checkStep(check: StepToCheck): Promise<void>;
  /** The run reached an end. The port closes what the run left open, such as its questions. */
  runEnded(run: RunStart, end: string): Promise<void>;
}

export type AnswerVerdict = { kind: "accepted" } | { kind: "refused"; reason: string };

/**
 * `start`, `finish`, `trouble`, `answer`, `resume` and `stop` return once their own move is on
 * disk. What follows from the move is made afterwards, and `settled` waits for it. A caller is
 * often the step that just finished, and the next step may need the room that caller still holds,
 * so waiting for the next step inside the call would wait for ever.
 */
export interface RunDriver {
  start(run: RunStart): Promise<void>;
  /** Makes every move that is due. Safe to call at any time, and more than once. */
  advance(runId: string): Promise<Decision>;
  finish(runId: string, call: FinishCall): Promise<FinishVerdict>;
  /** Trouble only Vorteo gives: the doer failed, or ran out of time. */
  trouble(
    runId: string,
    ticket: Ticket,
    outcome: "failed" | "timed out",
    summary: string,
    attachments?: string[],
  ): Promise<void>;
  answer(runId: string, place: string, answer: TroubleAnswer): Promise<AnswerVerdict>;
  pause(runId: string): Promise<void>;
  resume(runId: string): Promise<void>;
  stop(runId: string): Promise<void>;
  /** After a restart: makes again every effect whose move is in the record, then carries on. */
  recover(runId: string): Promise<Decision>;
  /** Waits until nothing more is being made for the run. */
  settled(runId: string): Promise<void>;
}

export interface RunDriverOptions {
  store: RunRecordStore;
  ports: RunPorts;
  /**
   * Told when what follows from a move could not be made. The move is on disk, so `recover` or
   * the next `advance` makes it again. Without this, `settled` throws the failure.
   */
  onError?: (runId: string, error: unknown) => void;
}

type StartAction = Extract<Action, { kind: "start-step" }>;
type AskAction = Extract<Action, { kind: "ask-you" }>;

type Effect =
  | { kind: "start"; action: StartAction }
  | { kind: "stop"; ticket: Ticket; why: StopReason }
  | { kind: "ask"; action: AskAction; askedN: number }
  | { kind: "end"; end: string };

interface Due {
  decision: Decision;
  effects: Effect[];
}

/** A decision whose moves change nothing would be written for ever. */
const MOST_ROUNDS = 1000;

function sameTicket(left: Ticket, right: Ticket): boolean {
  return left.place === right.place && left.try === right.try && left.attempt === right.attempt;
}

function linkOf(moves: Move[], ticket: Ticket): StepLink | null {
  for (const move of moves) {
    if (move.move === "started" && sameTicket(move.ticket, ticket)) return move.link;
  }
  return null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The questions still open: asked, with no answer written after them at that place. */
function openQuestions(moves: Move[]): Extract<Move, { move: "asked-you" }>[] {
  const open = new Map<string, Extract<Move, { move: "asked-you" }>>();
  for (const move of moves) {
    if (move.move === "asked-you") open.set(move.place, move);
    if (move.move === "you-answered") open.delete(move.place);
  }
  return [...open.values()];
}

/**
 * What `decide` said just before a move was written. The record up to that move gives the same
 * answer as it did then, so nothing about a start or a question needs storing twice.
 */
function actionsBefore(graph: SavedGraph, moves: Move[], n: number): Action[] {
  return decide(
    graph,
    moves.filter((move) => move.n < n),
  ).actions;
}

export function createRunDriver({ store, ports, onError }: RunDriverOptions): RunDriver {
  const turns = new Map<string, Promise<void>>();
  const following = new Map<string, Set<Promise<void>>>();
  const failures = new Map<string, unknown>();

  /** One reader-then-writer of a run's record at a time, so no two decide from the same record. */
  function inTurn<T>(runId: string, action: () => Promise<T>): Promise<T> {
    const result = (turns.get(runId) ?? Promise.resolve()).then(action);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    turns.set(runId, settled);
    void settled.then(() => {
      if (turns.get(runId) === settled) turns.delete(runId);
      return undefined;
    });
    return result;
  }

  function graphOf(record: RunRecord): Promise<SavedGraph> {
    return ports.loadGraph(record.start.graph.id, record.start.graph.version);
  }

  /** Writes the moves of one action and names the effect to make once they are on disk. */
  async function write(runId: string, action: Action): Promise<Effect | null> {
    switch (action.kind) {
      case "record":
        await store.append(runId, action.body);
        return action.body.move === "ended" ? { kind: "end", end: action.body.end } : null;
      case "start-step":
        await store.append(runId, { move: "about-to-start", ticket: action.ticket });
        return { kind: "start", action };
      case "stop-step":
        await store.append(runId, { move: "closed", ticket: action.ticket, why: action.why });
        return { kind: "stop", ticket: action.ticket, why: action.why };
      case "ask-you": {
        const asked = await store.append(runId, { move: "asked-you", place: action.place });
        return { kind: "ask", action, askedN: asked.n };
      }
    }
  }

  /** Call in turn. Writes what is due until an effect is owed or nothing is left to write. */
  async function writeDue(runId: string): Promise<Due> {
    for (let round = 0; round < MOST_ROUNDS; round += 1) {
      const record = await store.read(runId);
      const decision = decide(await graphOf(record), record.moves);
      const effects: Effect[] = [];
      for (const action of decision.actions) {
        const effect = await write(runId, action);
        if (effect) effects.push(effect);
      }
      if (effects.length || !decision.actions.length) return { decision, effects };
    }
    throw new Error(`Run ${runId} kept writing moves without getting anywhere.`);
  }

  /** Call in turn. Writes the trouble only while the ticket is still open. */
  async function writeTrouble(
    runId: string,
    ticket: Ticket,
    outcome: "failed" | "timed out",
    summary: string,
    attachments: string[] = [],
  ): Promise<boolean> {
    const record = await store.read(runId);
    const { open } = decide(await graphOf(record), record.moves);
    if (!open.some((candidate) => sameTicket(candidate, ticket))) return false;
    await store.append(runId, {
      move: "finished",
      ticket,
      outcome,
      result: { summary, values: {}, commit: null, attachments },
    });
    return true;
  }

  async function perform(runId: string, effect: Effect): Promise<void> {
    const record = await store.read(runId);
    const run = record.start;
    if (effect.kind === "end") {
      await ports.runEnded(run, effect.end);
      return;
    }
    if (effect.kind === "ask") {
      const { place, outcome, options, paths } = effect.action;
      await ports.askYou({ run, askedN: effect.askedN, place, outcome, options, paths });
      return;
    }
    if (effect.kind === "stop") {
      await ports.stopStep(await stopOf(record, effect.ticket, effect.why));
      return;
    }
    const { ticket, step, given } = effect.action;
    let link: StepLink;
    try {
      link = await ports.startStep({ run, ticket, step, given });
    } catch (error) {
      // A step that could not begin is trouble like any other, so the graph or You decide.
      await inTurn(runId, () =>
        writeTrouble(runId, ticket, "failed", `The step could not start: ${messageOf(error)}`),
      );
      return;
    }
    await inTurn(runId, async () => {
      const latest = await store.read(runId);
      if (linkOf(latest.moves, ticket)) return;
      await store.append(runId, { move: "started", ticket, link });
    });
  }

  async function stopOf(record: RunRecord, ticket: Ticket, why: StopReason): Promise<StepToStop> {
    const step = stepAt(await graphOf(record), ticket.place);
    return { run: record.start, ticket, step, link: linkOf(record.moves, ticket), why };
  }

  async function advance(runId: string): Promise<Decision> {
    for (let round = 0; round < MOST_ROUNDS; round += 1) {
      const { decision, effects } = await inTurn(runId, () => writeDue(runId));
      if (!effects.length) return decision;
      await Promise.all(effects.map((effect) => perform(runId, effect)));
    }
    throw new Error(`Run ${runId} kept making moves without getting anywhere.`);
  }

  /** Makes what follows from a move just written, without keeping the caller waiting for it. */
  function follow(runId: string): void {
    const work = advance(runId).then(
      () => undefined,
      (error: unknown) => {
        if (onError) onError(runId, error);
        else failures.set(runId, error);
      },
    );
    const set = following.get(runId) ?? new Set();
    following.set(runId, set);
    set.add(work);
    void work.then(() => {
      set.delete(work);
      if (!set.size && following.get(runId) === set) following.delete(runId);
      return undefined;
    });
  }

  /** Call in turn. Writes one move when `guard` allows it on the record as it stands. */
  async function appendWhen(
    runId: string,
    body: MoveBody,
    guard: (record: RunRecord, decision: Decision) => boolean,
  ): Promise<boolean> {
    const record = await store.read(runId);
    const decision = decide(await graphOf(record), record.moves);
    if (!guard(record, decision)) return false;
    await store.append(runId, body);
    return true;
  }

  function isPaused(moves: Move[]): boolean {
    let paused = false;
    for (const move of moves) {
      if (move.move === "paused") paused = true;
      if (move.move === "resumed") paused = false;
    }
    return paused;
  }

  /** Call in turn. The effects owed for moves already in the record. */
  async function owed(runId: string): Promise<{ effects: Effect[]; checks: StepToCheck[] }> {
    const record = await store.read(runId);
    const graph = await graphOf(record);
    const { moves, start: run } = record;
    const effects: Effect[] = [];
    const checks: StepToCheck[] = [];

    for (const move of moves) {
      if (move.move === "closed") {
        effects.push({ kind: "stop", ticket: move.ticket, why: move.why });
      }
    }
    for (const asked of openQuestions(moves)) {
      const action = actionsBefore(graph, moves, asked.n).find(
        (candidate): candidate is AskAction =>
          candidate.kind === "ask-you" && candidate.place === asked.place,
      );
      if (action) effects.push({ kind: "ask", action, askedN: asked.n });
    }
    const { open, ended } = decide(graph, moves);
    if (ended !== null) effects.push({ kind: "end", end: ended });
    for (const ticket of open) {
      const begun = moves.find(
        (move): move is Extract<Move, { move: "about-to-start" }> =>
          move.move === "about-to-start" && sameTicket(move.ticket, ticket),
      );
      if (!begun) continue;
      const action = actionsBefore(graph, moves, begun.n).find(
        (candidate): candidate is StartAction =>
          candidate.kind === "start-step" && sameTicket(candidate.ticket, ticket),
      );
      if (!action) {
        await writeTrouble(runId, ticket, "failed", "The record no longer explains this start.");
        continue;
      }
      const link = linkOf(moves, ticket);
      if (link) checks.push({ run, ticket, step: action.step, given: action.given, link });
      else effects.push({ kind: "start", action });
    }
    return { effects, checks };
  }

  return {
    async start(run) {
      await store.create(run);
      follow(run.runId);
    },
    advance,
    async finish(runId, call) {
      const verdict = await inTurn(runId, async () => {
        const record = await store.read(runId);
        const judged = judgeFinish(await graphOf(record), record.moves, call);
        if (judged.kind === "accepted") await store.append(runId, judged.body);
        return judged;
      });
      if (verdict.kind === "accepted") follow(runId);
      return verdict;
    },
    async trouble(runId, ticket, outcome, summary, attachments) {
      const written = await inTurn(runId, () =>
        writeTrouble(runId, ticket, outcome, summary, attachments),
      );
      if (!written) return;
      try {
        if (outcome === "timed out") {
          await ports.stopStep(await stopOf(await store.read(runId), ticket, "timed out"));
        }
      } finally {
        // The outcome is on disk, so a stop that failed must not hold up what follows from it.
        follow(runId);
      }
    },
    async answer(runId, place, answer) {
      const verdict = await inTurn(runId, async (): Promise<AnswerVerdict> => {
        const record = await store.read(runId);
        const graph = await graphOf(record);
        const asked = openQuestions(record.moves).find((question) => question.place === place);
        if (!asked) return { kind: "refused", reason: "No question is open at this place." };
        const question = actionsBefore(graph, record.moves, asked.n).find(
          (candidate): candidate is AskAction =>
            candidate.kind === "ask-you" && candidate.place === place,
        );
        if (!question?.options.includes(answer.choice)) {
          return { kind: "refused", reason: "This question does not offer that answer." };
        }
        if (answer.choice === "carry-on") {
          const offered =
            answer.path === null ? !question.paths.length : question.paths.includes(answer.path);
          if (!offered) {
            const paths = question.paths.join(", ");
            return {
              kind: "refused",
              reason: paths
                ? `Pick one of these paths: ${paths}.`
                : "There is no path to pick here.",
            };
          }
        }
        await store.append(runId, { move: "you-answered", place, answer });
        return { kind: "accepted" };
      });
      if (verdict.kind === "accepted") follow(runId);
      return verdict;
    },
    async pause(runId) {
      await inTurn(runId, () =>
        appendWhen(
          runId,
          { move: "paused" },
          (record, decision) => decision.ended === null && !isPaused(record.moves),
        ),
      );
    },
    async resume(runId) {
      const resumed = await inTurn(runId, () =>
        appendWhen(
          runId,
          { move: "resumed" },
          (record, decision) => decision.ended === null && isPaused(record.moves),
        ),
      );
      if (resumed) follow(runId);
    },
    async stop(runId) {
      await inTurn(runId, () =>
        appendWhen(
          runId,
          { move: "stop-pressed" },
          (record, decision) =>
            decision.ended === null && !record.moves.some((move) => move.move === "stop-pressed"),
        ),
      );
      follow(runId);
    },
    async recover(runId) {
      const { effects, checks } = await inTurn(runId, () => owed(runId));
      await Promise.all(effects.map((effect) => perform(runId, effect)));
      await Promise.all(checks.map((check) => ports.checkStep(check)));
      return advance(runId);
    },
    async settled(runId) {
      for (let work = following.get(runId); work?.size; work = following.get(runId)) {
        await Promise.all(work);
      }
      if (!failures.has(runId)) return;
      const failure = failures.get(runId);
      failures.delete(runId);
      throw failure;
    },
  };
}
