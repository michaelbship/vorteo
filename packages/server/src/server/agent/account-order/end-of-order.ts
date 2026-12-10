import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import type { AccountOrderAfterLastChoice } from "@getpaseo/protocol/account-order";
import type { AgentQuestion, QuestionMutation } from "@getpaseo/protocol/agent-questions";
import { writeFileAtomic } from "../../atomic-file.js";
import type { OwnerAnswerInput } from "../questions/model.js";
import { QuestionError } from "../questions/model.js";
import type { AgentManager } from "../agent-manager.js";
import type { AgentStorage } from "../agent-storage.js";
import {
  judgeEndOfOrder,
  moveToOwnerChosenAccount,
  type AccountOrderTurnOptions,
  type EndOfOrderChoice,
  type EndOfOrderListener,
  type EndOfOrderVerdict,
  type OwnerChosenMove,
} from "./owner-send.js";

export const END_OF_ORDER_FILE = "account-order-decision.json";

/** The continuation for a stopped thread the owner moved at the end of the order. */
export const OWNER_CHOICE_CONTINUATION_TEXT =
  "Your previous turn stopped at a usage limit. Every account in the owner's order was out, and the owner chose another account for this thread. Check what was already done, then continue the authorized work, following the owner's latest instructions.";
const WAIT_OPTION = "wait";
const QUESTION_TEXT = "Every account in your order is out. What should the held threads do?";
/** Closed questions remembered, so a late answer to one is recognised and moves nothing. */
const MAX_CLOSED = 20;
/** How often open decisions are rechecked between held threads' own passes. */
export const END_OF_ORDER_SWEEP_MS = 60_000;
const USE_PREFIX = "use:";
// KNOWN-LIMITATION(account-order-ask-choice-cap): the question offers at most 5 "Use" accounts;
// accepted because each option needs a short label and owners keep few accounts; to close: page
// the choices or offer them by family.
const MAX_CHOICES = 5;

const DecisionSchema = z.object({
  id: z.string().uuid(),
  anchorAgentId: z.string(),
  askedAt: z.string(),
  earliestResetAt: z.string().nullable(),
  threads: z.array(z.string()),
  choices: z.array(
    z.object({ providerId: z.string(), label: z.string(), note: z.string().optional() }),
  ),
});
type Decision = z.infer<typeof DecisionSchema>;

const StateSchema = z.object({
  /** The one open question, for the episode now in progress. */
  open: DecisionSchema.nullable(),
  /** After the owner chose to wait for a known reset: no new question until then. */
  waitUntil: z.string().nullable(),
  /**
   * After the owner chose to wait with no reset reported: the threads waited for. No new
   * question until none of them is held, which means some account in the order has room.
   */
  waitingFor: z.array(z.string()).nullable().default(null),
  /** Questions this daemon asked and closed; a late answer to one moves nothing. */
  closed: z.array(z.string()).default([]),
  /**
   * The owner's "Use" answer for threads that were busy when it arrived. Applied when such a
   * thread is held again in the same episode, instead of asking again.
   */
  chosen: z
    .object({
      providerId: z.string(),
      label: z.string(),
      returnAfter: z.string().nullable(),
      threads: z.array(z.string()),
    })
    .nullable()
    .default(null),
});
type State = z.infer<typeof StateSchema>;

const EMPTY_STATE: State = {
  open: null,
  waitUntil: null,
  waitingFor: null,
  closed: [],
  chosen: null,
};

/** Why an open decision closed without an answer. */
type CloseReason = "reset-passed" | "setting-changed" | "none-held";

export interface EndOfOrderPorts {
  paseoHome: string;
  /** The owner's end-of-order choice, or null while moves are off. */
  readEndOfOrderChoice: () => Promise<AccountOrderAfterLastChoice | null>;
  /** The move rule's judgement of a thread now: still held at the end, and what it may take. */
  judge: (agentId: string) => Promise<EndOfOrderVerdict>;
  /** A thread's question as stored, to recognise this daemon's questions without its file. */
  readQuestion: (agentId: string, questionId: string) => Promise<AgentQuestion | null>;
  /** Every open question on every thread, to withdraw this daemon's orphaned ones at start. */
  listOpenQuestions?: () => Promise<Array<{ agentId: string; question: AgentQuestion }>>;
  /** Writes a daemon-owned question on a thread, whether or not the thread is loaded. */
  ask: (agentId: string, mutation: QuestionMutation) => Promise<void>;
  /** Saves the owner's answer as received; it is applied here, not sent into the thread. */
  closeAnswered: (agentId: string, input: OwnerAnswerInput) => Promise<AgentQuestion[]>;
  journal: (agentId: string, text: string) => Promise<void>;
  /** The thread's account now; a verdict computed before a move no longer applies. */
  currentProvider: (agentId: string) => Promise<string | null>;
  /** Loads the thread if needed, judges it again and moves it to the chosen account. */
  useAccount: (input: {
    agentId: string;
    provider: string;
    explanation: string;
    returnAfter: string | null;
  }) => Promise<OwnerChosenMove["outcome"]>;
  /** Runs once after the owner's choice was applied, so held schedules recheck at once. */
  afterOwnerChoice?: (provider: string) => void;
  logger: Logger;
  now?: () => number;
}

function formatReset(iso: string | null): string {
  if (!iso) return "the next reset (time not reported)";
  const at = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(iso));
  return `the earliest reset, ${at}`;
}

/**
 * One shared owner decision for ordinary threads held because every account in the owner's
 * order is out. With "Ask me", the first held thread carries one question in the owner's Open
 * questions; later threads of the same episode join it. With "Wait for a reset", threads just
 * wait and say why.
 *
 * The question has a life. It closes and is withdrawn when the earliest reset passes, when
 * moves are turned off or the end-of-order choice changes, or when no listed thread is held any
 * more; a later episode gets a new question with its own reset and choices. When an answer
 * arrives, every thread is judged again by the move rule, and only threads still held whose
 * chosen account is still eligible move. An answer to a closed question moves nothing.
 */
export class EndOfOrderDecisions implements EndOfOrderListener {
  private readonly file: string;
  private readonly now: () => number;
  private state: State | null = null;
  private lane: Promise<unknown> = Promise.resolve();
  /**
   * Threads already told why they wait, by thread and reset.
   * KNOWN-LIMITATION(account-order-wait-note-memory): kept in memory, so after a daemon restart a
   * held thread may record its wait reason once more; accepted because a repeated journal line is
   * harmless; to close: keep these keys in the decision file.
   */
  private readonly explained = new Set<string>();

  constructor(private readonly ports: EndOfOrderPorts) {
    this.file = path.join(ports.paseoHome, END_OF_ORDER_FILE);
    this.now = ports.now ?? Date.now;
  }

  noteWaiting(input: Parameters<EndOfOrderListener["noteWaiting"]>[0]): Promise<void> {
    return this.serial(() => this.noteWaitingNow(input));
  }

  /** Applies an answer to the shared question; null when the question is not this daemon's. */
  answer(agentId: string, input: OwnerAnswerInput): Promise<AgentQuestion[] | null> {
    return this.serial(() => this.answerNow(agentId, input));
  }

  /** Closes a decision whose episode is over and ends a wait that no longer applies. */
  sweep(): Promise<void> {
    return this.serial(() => this.refresh());
  }

  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  /** Rechecks the decision on a timer until `stop`; the timer never keeps the process alive. */
  startSweeping(everyMs: number, onError: (error: unknown) => void): void {
    this.stop();
    this.sweepTimer = setInterval(() => {
      this.sweep().catch(onError);
    }, everyMs);
    this.sweepTimer.unref?.();
  }

  /** Stops the sweep timer; called when the daemon closes. */
  stop(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  /**
   * Withdraws this daemon's account-order questions that no decision on file owns, such as
   * after its decision file was lost. Each is recognised by its text and options.
   */
  withdrawOrphans(): Promise<void> {
    return this.serial(async () => {
      const list = this.ports.listOpenQuestions;
      if (!list) return;
      const state = await this.read();
      let changed = false;
      for (const { agentId, question } of await list()) {
        if (question.id === state.open?.id || !isEndOfOrderQuestion(question)) continue;
        await this.askSafely(agentId, { operation: "withdraw", id: question.id });
        state.closed = [...state.closed.filter((id) => id !== question.id), question.id].slice(
          -MAX_CLOSED,
        );
        changed = true;
      }
      if (changed) await this.write(state);
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.lane.then(work);
    this.lane = next.catch(() => undefined);
    return next;
  }

  private async noteWaitingNow(input: Parameters<EndOfOrderListener["noteWaiting"]>[0]) {
    if ((await this.ports.currentProvider(input.agentId)) !== input.provider) return;
    // An old episode's question must never take in a new thread.
    await this.refresh();
    const choice = await this.ports.readEndOfOrderChoice();
    const state = await this.read();
    if (choice === "ask" && (await this.applyEarlierChoice(state, input.agentId))) return;
    const waiting = Boolean(state.waitUntil) || state.waitingFor !== null;
    const choices = input.choices.slice(0, MAX_CHOICES);
    if (choice !== "ask" || waiting || (!state.open && choices.length === 0)) {
      const why = waitReason(choice, Boolean(waiting));
      await this.explainOnce(
        input.agentId,
        input.earliestResetAt,
        `Every account in the owner's order is out. ${why}, so this thread continues after ${formatReset(input.earliestResetAt)}.`,
      );
      return;
    }
    if (state.open) {
      if (state.open.threads.includes(input.agentId)) return;
      state.open = { ...state.open, threads: [...state.open.threads, input.agentId] };
      await this.write(state);
      await this.ports.ask(state.open.anchorAgentId, {
        operation: "update",
        id: state.open.id,
        why: questionWhy(state.open),
      });
      await this.explainAsked(input.agentId, state.open);
      return;
    }
    // KNOWN-LIMITATION(account-order-ask-anchor): the shared question sits on the first held
    // thread; if that thread is archived while others are still held, the question stays on the
    // archived thread until the episode ends (reset, setting change, or no thread held);
    // accepted because questions are stored per thread and waiting stays safe; to close: store
    // daemon questions outside any thread, or re-anchor on archive.
    const decision: Decision = {
      id: randomUUID(),
      anchorAgentId: input.agentId,
      askedAt: new Date(this.now()).toISOString(),
      earliestResetAt: input.earliestResetAt,
      threads: [input.agentId],
      choices,
    };
    state.open = decision;
    await this.write(state);
    await this.ports.ask(decision.anchorAgentId, askMutation(decision));
    await this.explainAsked(input.agentId, decision);
  }

  private async answerNow(
    agentId: string,
    input: OwnerAnswerInput,
  ): Promise<AgentQuestion[] | null> {
    const state = await this.read();
    const decision = state.open;
    if (!decision || decision.anchorAgentId !== agentId || decision.id !== input.questionId)
      return this.answerClosed(agentId, input, state);
    const optionId = input.optionIds?.[0];
    const chosen = decision.choices.find(
      ({ providerId }) => optionId === `${USE_PREFIX}${providerId}`,
    );
    if (optionId !== WAIT_OPTION && !chosen)
      throw new QuestionError("invalid", "Choose one of the offered answers.");
    // Close the decision first so a retried answer cannot apply twice.
    this.forget(state, decision);
    const askStillOn = (await this.ports.readEndOfOrderChoice()) === "ask";
    if (askStillOn && !chosen) this.startWait(state, decision);
    if (askStillOn && chosen) {
      state.waitUntil = null;
      state.waitingFor = null;
    }
    state.chosen = null;
    await this.write(state);
    const questions = await this.ports.closeAnswered(agentId, {
      ...input,
      optionIds: [optionId!],
      source: "option",
    });
    if (!askStillOn)
      await this.journalSafely(
        agentId,
        `The owner answered the account-order question after "Move threads in this order" was turned off or the end-of-order choice changed, so nothing moved.`,
      );
    else if (chosen) await this.useForAll(decision, chosen);
    else
      for (const thread of decision.threads)
        await this.journalSafely(
          thread,
          `The owner chose to wait for ${formatReset(decision.earliestResetAt)} for the threads held at the end of the account order.`,
        );
    return questions;
  }

  /**
   * An answer to a question this daemon asked earlier and has since closed, or one it no longer
   * has on file: the answer is kept, nothing moves, and the thread says so. Other questions are
   * not this daemon's and go to the thread as usual.
   */
  private async answerClosed(
    agentId: string,
    input: OwnerAnswerInput,
    state: State,
  ): Promise<AgentQuestion[] | null> {
    const known =
      state.closed.includes(input.questionId) ||
      isEndOfOrderQuestion(await this.ports.readQuestion(agentId, input.questionId));
    if (!known) return null;
    const questions = await this.ports.closeAnswered(agentId, input);
    await this.journalSafely(
      agentId,
      "The owner answered an account-order question that had already closed, so nothing moved.",
    );
    return questions;
  }

  /**
   * A thread that was busy when the owner chose "Use" gets that answer now, instead of a new
   * question. True when it was handled (moved, or still busy and still waiting for it).
   */
  // KNOWN-LIMITATION(account-order-remembered-answer-reentry): a thread that stopped waiting and
  // ran out again within 60 seconds, before the episode's reset, can still take the remembered
  // answer (it must be waiting at that moment); accepted because the answer was the owner's for
  // this episode and the thread is again held at the end of the order; to close: drop the thread
  // from the remembered answer as soon as one of its turns starts.
  private async applyEarlierChoice(state: State, agentId: string): Promise<boolean> {
    const chosen = state.chosen;
    if (!chosen?.threads.includes(agentId)) return false;
    let outcome: OwnerChosenMove["outcome"] = "failed";
    try {
      outcome = await this.ports.useAccount({
        agentId,
        provider: chosen.providerId,
        explanation: `Every account in the owner's order was out, and the owner chose ${chosen.label} for the threads held there.`,
        returnAfter: chosen.returnAfter,
      });
    } catch (error) {
      this.ports.logger.warn(
        { agentId, errorName: error instanceof Error ? error.name : "unknown" },
        "Could not apply the owner's earlier end-of-order choice",
      );
    }
    if (outcome === "busy") return true;
    const rest = chosen.threads.filter((id) => id !== agentId);
    state.chosen = rest.length ? { ...chosen, threads: rest } : null;
    await this.write(state);
    if (outcome === "moved") {
      this.ports.afterOwnerChoice?.(chosen.providerId);
      return true;
    }
    return false;
  }

  /** "Wait": until the known reset, or with none reported, until no listed thread is held. */
  private startWait(state: State, decision: Decision) {
    if (decision.earliestResetAt) {
      state.waitUntil = decision.earliestResetAt;
      state.waitingFor = null;
    } else {
      state.waitUntil = null;
      state.waitingFor = [...decision.threads];
    }
  }

  private forget(state: State, decision: Decision) {
    state.open = null;
    state.closed = [...state.closed.filter((id) => id !== decision.id), decision.id].slice(
      -MAX_CLOSED,
    );
  }

  /** Brings the decision and any wait up to date with the clock, the setting and the threads. */
  private async refresh(): Promise<void> {
    const state = await this.read();
    let changed = false;
    if (state.waitUntil && Date.parse(state.waitUntil) <= this.now()) {
      state.waitUntil = null;
      changed = true;
    }
    if (state.waitingFor) {
      const held = await this.held(state.waitingFor);
      state.waitingFor = held.length > 0 ? held : null;
      changed = true;
    }
    if (state.chosen) {
      // The earlier answer lasts for its episode: until its reset, while "Ask me" is on, and
      // only for threads still held.
      const over =
        (state.chosen.returnAfter !== null && Date.parse(state.chosen.returnAfter) <= this.now()) ||
        (await this.ports.readEndOfOrderChoice()) !== "ask";
      const held = over ? [] : await this.held(state.chosen.threads);
      state.chosen = held.length ? { ...state.chosen, threads: held } : null;
      changed = true;
    }
    const decision = state.open;
    if (decision) {
      const reason = await this.closeReason(decision);
      if (reason) {
        await this.close(state, decision, reason);
        changed = true;
      } else {
        const held = await this.held(decision.threads);
        if (held.length < decision.threads.length) {
          state.open = { ...decision, threads: held };
          await this.askSafely(decision.anchorAgentId, {
            operation: "update",
            id: decision.id,
            why: questionWhy(state.open),
          });
          changed = true;
        }
      }
    }
    if (changed) await this.write(state);
  }

  private async closeReason(decision: Decision): Promise<CloseReason | null> {
    if (decision.earliestResetAt && Date.parse(decision.earliestResetAt) <= this.now())
      return "reset-passed";
    if ((await this.ports.readEndOfOrderChoice()) !== "ask") return "setting-changed";
    if ((await this.held(decision.threads)).length === 0) return "none-held";
    return null;
  }

  private async close(state: State, decision: Decision, reason: CloseReason) {
    this.forget(state, decision);
    this.ports.logger.info({ questionId: decision.id, reason }, "Account-order question closed");
    await this.askSafely(decision.anchorAgentId, { operation: "withdraw", id: decision.id });
  }

  /** The threads the move rule still holds at the end of the order. */
  private async held(threads: readonly string[]): Promise<string[]> {
    const held: string[] = [];
    for (const agentId of threads) {
      try {
        if ((await this.ports.judge(agentId)).held) held.push(agentId);
      } catch (error) {
        // A thread that cannot be judged is kept, so its wait is never dropped by mistake.
        held.push(agentId);
        this.ports.logger.warn(
          { agentId, errorName: error instanceof Error ? error.name : "unknown" },
          "Could not judge a thread held at the end of the account order",
        );
      }
    }
    return held;
  }

  private async askSafely(agentId: string, mutation: QuestionMutation) {
    try {
      await this.ports.ask(agentId, mutation);
    } catch (error) {
      this.ports.logger.warn(
        { agentId, errorName: error instanceof Error ? error.name : "unknown" },
        "Could not update the account-order question",
      );
    }
  }

  private async useForAll(decision: Decision, chosen: EndOfOrderChoice) {
    const busy: string[] = [];
    for (const agentId of decision.threads) {
      let outcome: OwnerChosenMove["outcome"] = "failed";
      try {
        outcome = await this.ports.useAccount({
          agentId,
          provider: chosen.providerId,
          explanation: `Every account in the owner's order was out, and the owner chose ${chosen.label} for the threads held there.`,
          returnAfter: decision.earliestResetAt,
        });
      } catch (error) {
        this.ports.logger.warn(
          { agentId, errorName: error instanceof Error ? error.name : "unknown" },
          "Could not apply the owner's end-of-order choice",
        );
      }
      // A thread no longer held (its account reset, or it moved on its own) stays as it is.
      if (outcome === "moved" || outcome === "not-held") continue;
      // A busy thread gets the same answer once it is idle and still held, without a new question.
      if (outcome === "busy") {
        busy.push(agentId);
        continue;
      }
      await this.journalSafely(
        agentId,
        `The owner chose ${chosen.label}, but this thread could not move there (it changed, is busy, or cannot run its model there). It keeps waiting for ${formatReset(decision.earliestResetAt)}.`,
      );
    }
    if (busy.length) {
      const state = await this.read();
      state.chosen = {
        providerId: chosen.providerId,
        label: chosen.label,
        returnAfter: decision.earliestResetAt,
        threads: busy,
      };
      await this.write(state);
    }
    this.ports.afterOwnerChoice?.(chosen.providerId);
  }

  private async explainAsked(agentId: string, decision: Decision) {
    await this.explainOnce(
      agentId,
      decision.id,
      `Every account in the owner's order is out. Vorteo asked the owner once for all held threads whether to wait for ${formatReset(decision.earliestResetAt)} or use another account; this thread waits until then.`,
    );
  }

  private async explainOnce(agentId: string, key: string | null, text: string) {
    const memo = `${agentId}:${key ?? "unknown"}`;
    if (this.explained.has(memo)) return;
    this.explained.add(memo);
    await this.journalSafely(agentId, text);
  }

  private async journalSafely(agentId: string, text: string) {
    try {
      await this.ports.journal(agentId, text);
    } catch (error) {
      this.ports.logger.warn(
        { agentId, errorName: error instanceof Error ? error.name : "unknown" },
        "Could not record why a thread waits at the end of the account order",
      );
    }
  }

  private async read(): Promise<State> {
    if (this.state) return this.state;
    try {
      const parsed = StateSchema.safeParse(JSON.parse(await readFile(this.file, "utf8")));
      this.state = parsed.success ? parsed.data : structuredClone(EMPTY_STATE);
    } catch {
      this.state = structuredClone(EMPTY_STATE);
    }
    return this.state;
  }

  private async write(state: State) {
    this.state = state;
    await writeFileAtomic(this.file, `${JSON.stringify(state, null, 2)}\n`);
  }
}

/** Why a held thread waits without a new question. */
function waitReason(choice: AccountOrderAfterLastChoice | null, ownerChoseWait: boolean): string {
  if (choice !== "ask") return "The owner's end-of-order choice is to wait";
  if (ownerChoseWait) return "The owner chose to wait";
  return "No other account in the owner's order can run this thread's model";
}

function questionWhy(decision: Decision): string {
  const count = decision.threads.length;
  const threads = count === 1 ? "1 thread is" : `${count} threads are`;
  return `${threads} held because every account in your order is out. Waiting is safe: they continue after ${formatReset(decision.earliestResetAt)}. Your answer applies to every thread held when you answer.`;
}

/**
 * This daemon's end-of-order question: its own text and only "wait" and "use:" options.
 * KNOWN-LIMITATION(account-order-orphan-question-text-match): the start-up orphan check and the
 * late-answer check recognise these questions by exact text and option layout; accepted because
 * a question carries no other mark of its asker; to close: change QUESTION_TEXT, askMutation and
 * this matcher together, or mark daemon questions in the question record.
 */
function isEndOfOrderQuestion(question: AgentQuestion | null): boolean {
  const input = question?.input;
  if (!question || question.question !== QUESTION_TEXT || input?.kind !== "choice") return false;
  const [first, ...rest] = input.options;
  return first?.id === WAIT_OPTION && rest.every(({ id }) => id.startsWith(USE_PREFIX));
}

function askMutation(decision: Decision): QuestionMutation {
  return {
    operation: "ask",
    id: decision.id,
    question: QUESTION_TEXT,
    why: questionWhy(decision),
    recommendedDefault: `Wait for ${formatReset(decision.earliestResetAt)}`,
    input: {
      kind: "choice",
      allowOther: false,
      options: [
        {
          id: WAIT_OPTION,
          label: "Wait for the earliest reset",
          description: formatReset(decision.earliestResetAt),
        },
        ...decision.choices.map(({ providerId, label, note }) => ({
          id: `${USE_PREFIX}${providerId}`,
          label: `Use ${label} for these threads`.slice(0, 80),
          ...(note ? { description: note } : {}),
        })),
      ],
    },
    recommendedOptionIds: [WAIT_OPTION],
  };
}

/**
 * Connects the shared end-of-order decision to the daemon: the owner's choice comes from the
 * saved order, questions and journal lines are daemon-owned, and the answer is applied here.
 */
export function startEndOfOrderDecisions(input: {
  paseoHome: string;
  turns: AccountOrderTurnOptions;
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  loadThread: (agentId: string) => Promise<void>;
  /** Lets held schedules recheck once the owner's choice moved their threads. */
  recheckSchedules?: (provider: string) => void;
  logger: Logger;
}): EndOfOrderDecisions {
  const { turns, agentManager, agentStorage, loadThread } = input;
  const decisions = new EndOfOrderDecisions({
    paseoHome: input.paseoHome,
    logger: input.logger,
    afterOwnerChoice: input.recheckSchedules,
    async readEndOfOrderChoice() {
      const reading = await turns.store.read();
      return reading.order.enabled ? reading.order.afterLast : null;
    },
    judge: (agentId) => judgeEndOfOrder(turns, agentId),
    async listOpenQuestions() {
      return (await agentStorage.list()).flatMap((record) =>
        (record.questions ?? [])
          .filter((question) => question.status === "open")
          .map((question) => ({ agentId: record.id, question })),
      );
    },
    async readQuestion(agentId, questionId) {
      const questions = await agentManager.readQuestions(agentId).catch(() => []);
      return questions.find(({ id }) => id === questionId) ?? null;
    },
    ask: (agentId, mutation) => agentManager.askDaemonQuestion(agentId, mutation),
    closeAnswered: (agentId, answer) => agentManager.closeDaemonQuestion(agentId, answer),
    journal: (agentId, text) => agentManager.appendDaemonJournal(agentId, text),
    async currentProvider(agentId) {
      return (
        agentManager.getAgent(agentId)?.provider ??
        (await agentStorage.get(agentId))?.provider ??
        null
      );
    },
    async useAccount(move) {
      // A thread no longer held is not loaded just to be left alone.
      if (!(await judgeEndOfOrder(turns, move.agentId)).held) return "not-held";
      await loadThread(move.agentId);
      const { outcome, stopKey } = await moveToOwnerChosenAccount(turns, move);
      if (outcome !== "moved") return outcome;
      // A queued message held on the old account is delivered on the new one.
      agentManager.wakeMessageQueue(move.agentId);
      if (stopKey)
        await agentManager.queueAccountOrderContinuation(
          move.agentId,
          stopKey,
          OWNER_CHOICE_CONTINUATION_TEXT,
        );
      return outcome;
    },
  });
  turns.endOfOrder = decisions;
  // KNOWN-LIMITATION(account-order-answer-after-rollback): if the daemon is rolled back to a
  // release without this decision while a shared question is open, and the owner answers it
  // there, that daemon delivers the answer into the anchor thread as an ordinary answer; nothing
  // moves; accepted because a rolled-back daemon runs none of this code; to close: withdraw open
  // account-order questions before a rollback. With this release, an answer to a closed
  // question, or to one whose decision file was lost, is recognised and moves nothing.
  agentManager.setQuestionInterceptor((agentId, answer) => decisions.answer(agentId, answer));
  // Episodes also end between held threads' own passes: the reset passes, or moves turn off.
  // The daemon calls `stop` when it closes.
  const warn = (what: string) => (error: unknown) =>
    input.logger.warn({ errorName: error instanceof Error ? error.name : "unknown" }, what);
  decisions.startSweeping(
    END_OF_ORDER_SWEEP_MS,
    warn("Could not recheck the account-order question"),
  );
  decisions.withdrawOrphans().catch(warn("Could not withdraw orphaned account-order questions"));
  return decisions;
}
