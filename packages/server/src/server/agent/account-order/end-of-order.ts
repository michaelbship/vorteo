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
  moveToOwnerChosenAccount,
  type AccountOrderTurnOptions,
  type EndOfOrderChoice,
  type EndOfOrderListener,
} from "./owner-send.js";

export const END_OF_ORDER_FILE = "account-order-decision.json";

/** The continuation for a stopped thread the owner moved at the end of the order. */
export const OWNER_CHOICE_CONTINUATION_TEXT =
  "Your previous turn stopped at a usage limit. Every account in the owner's order was out, and the owner chose another account for this thread. Check what was already done, then continue the authorized work, following the owner's latest instructions.";
const WAIT_OPTION = "wait";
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
  choices: z.array(z.object({ providerId: z.string(), label: z.string() })),
});
type Decision = z.infer<typeof DecisionSchema>;

const StateSchema = z.object({
  open: DecisionSchema.nullable(),
  /** After the owner chose to wait, threads that reach the end wait without a new question. */
  waitUntil: z.string().nullable(),
});
type State = z.infer<typeof StateSchema>;

export interface EndOfOrderPorts {
  paseoHome: string;
  /** The owner's end-of-order choice; the source of the order may change. */
  readEndOfOrderChoice: () => Promise<AccountOrderAfterLastChoice | null>;
  /** Writes a daemon-owned question on a thread, whether or not the thread is loaded. */
  ask: (agentId: string, mutation: QuestionMutation) => Promise<void>;
  /** Saves the owner's answer as received; it is applied here, not sent into the thread. */
  closeAnswered: (agentId: string, input: OwnerAnswerInput) => Promise<AgentQuestion[]>;
  journal: (agentId: string, text: string) => Promise<void>;
  /** The thread's account now; a verdict computed before a move no longer applies. */
  currentProvider: (agentId: string) => Promise<string | null>;
  /** Loads the thread if needed and moves it to the chosen account. */
  useAccount: (input: {
    agentId: string;
    provider: string;
    explanation: string;
    returnAfter: string | null;
  }) => Promise<boolean>;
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
 * questions; later threads join the same decision, and the answer applies to every thread held
 * when it arrives. With "Wait for a reset", threads just wait and say why.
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

  /** Applies an answer to the shared question; null when the question is not this decision's. */
  answer(agentId: string, input: OwnerAnswerInput): Promise<AgentQuestion[] | null> {
    return this.serial(() => this.answerNow(agentId, input));
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.lane.then(work);
    this.lane = next.catch(() => undefined);
    return next;
  }

  private async noteWaitingNow(input: Parameters<EndOfOrderListener["noteWaiting"]>[0]) {
    if ((await this.ports.currentProvider(input.agentId)) !== input.provider) return;
    const choice = await this.ports.readEndOfOrderChoice();
    const state = await this.read();
    const waiting = state.waitUntil && Date.parse(state.waitUntil) > this.now();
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
    // thread, and if that thread is archived before the owner answers, the decision stays open
    // and later held threads only join it; accepted because questions are stored per thread and
    // waiting stays safe; to close: store daemon questions outside any thread, or re-anchor on
    // archive.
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
      return null;
    const optionId = input.optionIds?.[0];
    const chosen = decision.choices.find(
      ({ providerId }) => optionId === `${USE_PREFIX}${providerId}`,
    );
    if (optionId !== WAIT_OPTION && !chosen)
      throw new QuestionError("invalid", "Choose one of the offered answers.");
    // Close the decision first so a retried answer cannot apply twice.
    state.open = null;
    state.waitUntil = chosen ? null : decision.earliestResetAt;
    await this.write(state);
    const questions = await this.ports.closeAnswered(agentId, {
      ...input,
      optionIds: [optionId!],
      source: "option",
    });
    if (chosen) await this.useForAll(decision, chosen);
    else
      for (const thread of decision.threads)
        await this.journalSafely(
          thread,
          `The owner chose to wait for ${formatReset(decision.earliestResetAt)} for the threads held at the end of the account order.`,
        );
    return questions;
  }

  private async useForAll(decision: Decision, chosen: EndOfOrderChoice) {
    for (const agentId of decision.threads) {
      let moved = false;
      try {
        moved = await this.ports.useAccount({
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
      if (!moved)
        await this.journalSafely(
          agentId,
          `The owner chose ${chosen.label}, but this thread could not move there (it changed, is busy, or cannot run its model there). It keeps waiting for ${formatReset(decision.earliestResetAt)}.`,
        );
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
      this.state = parsed.success ? parsed.data : { open: null, waitUntil: null };
    } catch {
      this.state = { open: null, waitUntil: null };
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

function askMutation(decision: Decision): QuestionMutation {
  return {
    operation: "ask",
    id: decision.id,
    question: "Every account in your order is out. What should the held threads do?",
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
        ...decision.choices.map(({ providerId, label }) => ({
          id: `${USE_PREFIX}${providerId}`,
          label: `Use ${label} for these threads`.slice(0, 80),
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
      return reading.kind === "stored" ? reading.order.afterLast : null;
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
      await loadThread(move.agentId);
      const { moved, stopKey } = await moveToOwnerChosenAccount(turns, move);
      // A queued message held on the old account is delivered on the new one.
      if (moved) agentManager.wakeMessageQueue(move.agentId);
      if (moved && stopKey)
        await agentManager.queueAccountOrderContinuation(
          move.agentId,
          stopKey,
          OWNER_CHOICE_CONTINUATION_TEXT,
        );
      return moved;
    },
  });
  turns.endOfOrder = decisions;
  agentManager.setQuestionInterceptor((agentId, answer) => decisions.answer(agentId, answer));
  return decisions;
}
