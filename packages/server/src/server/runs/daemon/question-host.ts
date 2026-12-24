import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import {
  ensureUnarchivedAgentLoaded,
  type EnsureAgentLoadedDeps,
} from "../../agent/agent-loading.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import { DAEMON_ASKED_BY_PREFIX, QuestionError } from "../../agent/questions/model.js";
import type { QuestionHost } from "../ports/owner-questions.js";

interface QuestionHostOptions extends EnsureAgentLoadedDeps {
  agentManager: AgentManager;
  setQuestionChangedCallback(
    callback: ((agentId: string, questionId: string) => void) | undefined,
  ): void;
}

function prefix(runId: string) {
  return `${DAEMON_ASKED_BY_PREFIX}run:${runId}:`;
}

function owned(questions: AgentQuestion[], id: string, askedBy: string) {
  const found = questions.find((q) => q.id === id);
  if (found && found.askedBy !== askedBy)
    throw new QuestionError("conflict", "Another question already uses this ID.");
  return found ?? null;
}

export function createQuestionHost(options: QuestionHostOptions): QuestionHost {
  const { agentManager } = options;

  async function withdraw(agentId: string, id: string) {
    try {
      // Closing a run must also work when its starting thread has been unloaded.
      await agentManager.askDaemonQuestion(agentId, { operation: "withdraw", id });
    } catch (error) {
      if (!(error instanceof QuestionError)) throw error;
      if (error.code === "not_found") return;
      if (error.code !== "conflict") throw error;
      const questions = await agentManager.readQuestions(agentId);
      if (questions.some((q) => q.id === id && q.status === "open")) throw error;
    }
  }

  return {
    async read({ run, key }, id) {
      const questions = await agentManager.readQuestions(run.startedBy.agentId);
      const askedBy = prefix(run.runId) + key;
      if (id) return owned(questions, id, askedBy);
      return questions.findLast((q) => q.askedBy === askedBy) ?? owned(questions, key, askedBy);
    },
    async ask({ run, key }, mutation) {
      const { agentId } = run.startedBy;
      await ensureUnarchivedAgentLoaded(agentId, options);
      const askedBy = prefix(run.runId) + key;
      const questions = await agentManager.mutateQuestions(agentId, mutation, { askedBy });
      const saved = owned(questions, mutation.id, askedBy);
      if (!saved) throw new QuestionError("not_found", "The thread did not save the question.");
      return saved;
    },
    async withdraw(run, key) {
      const { agentId } = run.startedBy;
      const marker = prefix(run.runId);
      let questions;
      try {
        questions = await agentManager.readQuestions(agentId);
      } catch (error) {
        if (error instanceof QuestionError && error.code === "not_found") return;
        throw error;
      }
      for (const q of questions) {
        if (q.status !== "open" || !q.askedBy.startsWith(marker)) continue;
        if (!key || q.askedBy === marker + key) await withdraw(agentId, q.id);
      }
    },
    onChange(listener) {
      options.setQuestionChangedCallback((agentId, id) => {
        void listener(agentId, id);
      });
      return () => options.setQuestionChangedCallback(undefined);
    },
  };
}
