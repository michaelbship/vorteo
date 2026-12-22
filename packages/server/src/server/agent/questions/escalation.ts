import { questionOptions, type AgentQuestion } from "@getpaseo/protocol/agent-questions";
import type { AgentLifecycleStatus } from "@getpaseo/protocol/agent-lifecycle";
import type { UsageLimitHold } from "@getpaseo/protocol/usage-limit";

/** Default per-hop timeout before a stalled supervisor's question auto-advances up the ladder. */
export const DEFAULT_QUESTION_ESCALATION_TIMEOUT_MS = 3 * 60_000;

/** Hard cap on total time a question may wait in supervisor review before promoting to the owner. */
export const DEFAULT_QUESTION_ESCALATION_TOTAL_CAP_MS = 5 * 60_000;

/** Fast backoff delays before falling back to periodic retries after transient storage errors. */
export const DEFAULT_QUESTION_ESCALATION_RETRY_DELAYS_MS: readonly number[] = [
  5_000, 15_000, 60_000, 300_000,
];

/** Coarse periodic retry interval used once fast backoff exhausts so questions never orphan. */
export const DEFAULT_QUESTION_ESCALATION_FALLBACK_RETRY_MS = 5 * 60_000;

export interface QuestionEscalationConfig {
  timeoutMs: number;
  totalCapMs: number;
  retryDelaysMs: readonly number[];
  fallbackRetryMs: number;
}

export function resolveQuestionEscalationConfig(options: {
  questionEscalationTimeoutMs?: number;
  questionEscalationTotalCapMs?: number;
  questionEscalationRetryDelaysMs?: readonly number[];
  questionEscalationFallbackRetryMs?: number;
}): QuestionEscalationConfig {
  return {
    timeoutMs: options.questionEscalationTimeoutMs ?? DEFAULT_QUESTION_ESCALATION_TIMEOUT_MS,
    totalCapMs: options.questionEscalationTotalCapMs ?? DEFAULT_QUESTION_ESCALATION_TOTAL_CAP_MS,
    retryDelaysMs:
      options.questionEscalationRetryDelaysMs ?? DEFAULT_QUESTION_ESCALATION_RETRY_DELAYS_MS,
    fallbackRetryMs:
      options.questionEscalationFallbackRetryMs ?? DEFAULT_QUESTION_ESCALATION_FALLBACK_RETRY_MS,
  };
}

export function questionEscalationDeadline(
  question: Pick<AgentQuestion, "askedAt" | "reviewerAssignedAt">,
  hopTimeoutMs: number,
  totalCapMs: number,
): { deadlineMs: number; totalCapDeadlineMs: number } | null {
  const assignedAt = Date.parse(question.reviewerAssignedAt ?? question.askedAt);
  if (Number.isNaN(assignedAt)) return null;
  const hopDeadlineMs = assignedAt + hopTimeoutMs;
  const askedAt = Date.parse(question.askedAt);
  const totalCapDeadlineMs = Number.isNaN(askedAt) ? hopDeadlineMs : askedAt + totalCapMs;
  return {
    deadlineMs: Math.min(hopDeadlineMs, totalCapDeadlineMs),
    totalCapDeadlineMs,
  };
}

const MAX_WHY_LENGTH = 2000;
const QUESTION_REVIEW_MESSAGE_PREFIX = "question-review-";

export interface ChildQuestionEntry {
  agentId: string;
  agentTitle: string | null;
  workspaceId: string | null;
  question: AgentQuestion;
}

export interface SupervisorQuestionNotification {
  recipientId: string;
  questionId: string;
  messageId: string;
  text: string;
  sourceAgentId: string;
  sourceAgentTitle?: string | null;
}

export type QuestionEscalationNotifier = (
  notification: SupervisorQuestionNotification,
) => void | Promise<void>;

export interface SupervisorCandidateState {
  archivedAt?: string | null;
  internal?: boolean;
  status: AgentLifecycleStatus;
  quotaPausedAt?: string | null;
  usageLimitHold?: Pick<UsageLimitHold, "releasedAt"> | null;
  importHold?: unknown;
  providerOutOfUse?: boolean;
}

/** True when a candidate ancestor is live and available to triage a subagent's question. */
export function isEligibleQuestionSupervisor(
  candidate: SupervisorCandidateState | null | undefined,
): boolean {
  if (!candidate) return false;
  if (candidate.archivedAt || candidate.internal) return false;
  if (candidate.providerOutOfUse) return false;
  if (candidate.status === "error" || candidate.status === "closed") return false;
  if (candidate.quotaPausedAt) return false;
  if (candidate.usageLimitHold && !candidate.usageLimitHold.releasedAt) return false;
  if (candidate.importHold) return false;
  return true;
}

/** Stable message ID identifying one question-review hop. */
export function questionReviewMessageId(questionId: string, reviewerAgentId: string): string {
  return `${QUESTION_REVIEW_MESSAGE_PREFIX}${questionId}-${reviewerAgentId}`;
}

export function isQuestionReviewMessageId(messageId: string): boolean {
  return messageId.startsWith(QUESTION_REVIEW_MESSAGE_PREFIX);
}

/**
 * A supervisor archived before its review prompt arrived cannot answer; failing the batch
 * promotes the question onward instead of leaving it with nobody.
 */
export function assertQuestionReviewDelivered(
  batch: { recipientId: string; messageIds: readonly string[] },
  skipped: boolean | undefined,
): void {
  if (skipped && batch.messageIds.some(isQuestionReviewMessageId)) {
    throw new Error(`Supervisor thread ${batch.recipientId} was archived before delivery.`);
  }
}

/** Formats the supervisor review prompt delivered when a child question climbs to a supervisor. */
export function formatSupervisorQuestionPrompt(entry: ChildQuestionEntry): string {
  const { question } = entry;
  const who = entry.agentTitle ? `${entry.agentTitle} (${entry.agentId})` : entry.agentId;
  const lines = [
    `Subagent ${who} asked a question that is currently out of the owner's Global Open Questions inbox while you review it.`,
    "",
    `Originator thread ID: ${entry.agentId}`,
    `Question ID: ${question.id}`,
    `Question: ${question.question}`,
    `Why: ${question.why}`,
    `Recommended default: ${question.recommendedDefault}`,
  ];
  const options = questionOptions(question.input);
  if (options.length > 0) {
    lines.push(`Options: ${options.map((opt) => `${opt.id} (${opt.label})`).join(", ")}`);
  }
  const priorNotes = (question.escalationTrail ?? []).filter((hop) => hop.note);
  if (priorNotes.length > 0) {
    lines.push(
      "Prior escalation notes:",
      ...priorNotes.map((hop) => `- ${hop.agentTitle ?? hop.agentId}: ${hop.note}`),
    );
  }
  lines.push(
    "",
    'Decide with update_questions (or call get_questions with scope "children" to list all pending child questions):',
    `- ONLY call resolve for internal technical, routing, or already-delegated questions you hold explicit authority to answer: mutation: { operation: "resolve", agentId: "${entry.agentId}", id: "${question.id}", answer: "..." }. NEVER call resolve on product, UX, visual, priority, or authorization choices.`,
    `- For any product, UX, visual, priority, authorization, or uncertain decision, call escalate immediately: mutation: { operation: "escalate", agentId: "${entry.agentId}", id: "${question.id}", ... } (optionally polishing question/why/recommendedDefault, adding a short note, or passing an upgraded artifact to publish directly on the originator thread). Do NOT re-ask this question from your own thread, and do NOT end your turn without calling resolve or escalate (unhandled questions auto-escalate when your turn finishes).`,
  );
  return lines.join("\n");
}

/** Attaches a supervisor-upgraded artifact link (published onto the originator's gallery) within `why`'s size cap. */
export function mergeUpgradedArtifactIntoWhy(
  why: string,
  version: { id: string; title: string },
): string {
  const token = `vorteo-artifact:${version.id}`;
  if (why.includes(token)) return why;
  const suffix = `\n\nUpdated visual: [${version.title}](${token})`;
  if (why.length + suffix.length <= MAX_WHY_LENGTH) return `${why}${suffix}`;
  const budget = Math.max(0, MAX_WHY_LENGTH - suffix.length - 1);
  return `${why.slice(0, budget).trimEnd()}…${suffix}`;
}
