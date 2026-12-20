import type { LayoutSettingWord } from "@/layout-settings/registry";
import type { SupportingCardKind } from "@/stores/panel-store/state";
import type { ChecklistProgress } from "@/task-checklist/progress";

export function isPhoneCapsuleLayout(input: {
  compact: boolean;
  setting: LayoutSettingWord<"composer">;
}): boolean {
  return input.compact && input.setting === "floating";
}

interface ThreadAddress {
  serverId: string;
  agentId: string;
}

export function matchesPhoneThread(thread: ThreadAddress, sheet: ThreadAddress | null): boolean {
  return sheet?.serverId === thread.serverId && sheet.agentId === thread.agentId;
}

export function resolvePhoneThreadCardRoute(input: {
  thread: ThreadAddress;
  sheet: (ThreadAddress & { hostName: string | null }) | null;
  hasComposer: boolean;
}) {
  const inPhoneSheet = input.hasComposer && matchesPhoneThread(input.thread, input.sheet);
  return { inPhoneSheet, hostName: inPhoneSheet ? (input.sheet?.hostName ?? null) : null };
}

export interface PhoneComposerRowInput {
  /** The composer is drawing its phone row: a compact layout, including a narrow desktop window. */
  phone: boolean;
  /** The fullscreen editor keeps its own fixed toolbar. */
  fullscreen: boolean;
  /** Text, an attachment or other content that Send or Queue would deliver. */
  hasSubmission: boolean;
  /** The thread accepts queued messages and the layout offers a separate Queue button. */
  canQueue: boolean;
  isSubmitLoading: boolean;
}

export interface PhoneComposerRow {
  showQueue: boolean;
  showSend: boolean;
}

/**
 * A phone row draws only the actions that have something to act on. With an empty draft there is
 * nothing to send or queue, so neither button is drawn; with a draft both are. Queue stays beside
 * Send on an idle thread too: with a paused queue or messages already waiting it holds the draft
 * instead of delivering it.
 */
export function resolvePhoneComposerRow(input: PhoneComposerRowInput): PhoneComposerRow {
  if (!input.phone || input.fullscreen) return { showQueue: input.canQueue, showSend: true };
  return {
    showQueue: input.canQueue && input.hasSubmission,
    showSend: input.hasSubmission || input.isSubmitLoading,
  };
}

export interface PhoneThreadSignals {
  /** Questions in this thread that wait for the owner. */
  openQuestions: number;
  /** The thread has a questions card: something is open or was answered. */
  hasQuestions: boolean;
  /** Artifacts whose newest version the owner has not opened. */
  newArtifacts: number;
  /** Artifacts this thread published. */
  totalArtifacts: number;
  /** Subagents of this thread that are working right now. */
  liveSubagents: number;
  /** The thread's checklist, or null when it has none. */
  tasks: ChecklistProgress | null;
  /** The thread has journal entries. */
  hasJournal: boolean;
  /** Whole-number share of the context window in use, or null before the agent reports it. */
  contextPercent: number | null;
}

export const EMPTY_PHONE_THREAD_SIGNALS: PhoneThreadSignals = {
  openQuestions: 0,
  hasQuestions: false,
  newArtifacts: 0,
  totalArtifacts: 0,
  liveSubagents: 0,
  tasks: null,
  hasJournal: false,
  contextPercent: null,
};

export type PhoneMicroCardId =
  | "questions"
  | "artifacts"
  | "tasks"
  | "subagents"
  | "journal"
  | "context";
/** Colour follows the status rule: amber asks the owner, green is ready to review, grey is calm. */
export type PhoneMicroCardTone = "needs-you" | "review" | "calm";

export interface PhoneMicroCard {
  readonly id: PhoneMicroCardId;
  readonly tone: PhoneMicroCardTone;
  /** Short numeric label, so a card never needs truncation; empty for an icon-only card. */
  readonly label: string;
  readonly accessibilityLabel: string;
  /** The card the sheet unfolds when the micro card opens it. */
  readonly card: SupportingCardKind;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function questionsCard(signals: PhoneThreadSignals): PhoneMicroCard | null {
  if (signals.openQuestions > 0) {
    return {
      id: "questions",
      tone: "needs-you",
      label: String(signals.openQuestions),
      accessibilityLabel: `${plural(signals.openQuestions, "open question", "open questions")} for you`,
      card: "questions",
    };
  }
  if (!signals.hasQuestions) return null;
  return {
    id: "questions",
    tone: "calm",
    label: "",
    accessibilityLabel: "Questions, none open",
    card: "questions",
  };
}

function artifactsCard(signals: PhoneThreadSignals): PhoneMicroCard | null {
  if (signals.newArtifacts > 0) {
    return {
      id: "artifacts",
      tone: "review",
      label: `${signals.newArtifacts} new`,
      accessibilityLabel: plural(signals.newArtifacts, "new artifact", "new artifacts"),
      card: "previews",
    };
  }
  if (signals.totalArtifacts <= 0) return null;
  return {
    id: "artifacts",
    tone: "calm",
    label: String(signals.totalArtifacts),
    accessibilityLabel: plural(signals.totalArtifacts, "artifact", "artifacts"),
    card: "previews",
  };
}

function subagentsCard(signals: PhoneThreadSignals): PhoneMicroCard | null {
  if (signals.liveSubagents <= 0) return null;
  return {
    id: "subagents",
    tone: "calm",
    label: String(signals.liveSubagents),
    accessibilityLabel: `${plural(signals.liveSubagents, "subagent", "subagents")} working`,
    card: "subagents",
  };
}

function tasksCard(signals: PhoneThreadSignals): PhoneMicroCard | null {
  const tasks = signals.tasks;
  if (!tasks || tasks.total <= 0) return null;
  return {
    id: "tasks",
    tone: "calm",
    label: `${tasks.completed}/${tasks.total}`,
    accessibilityLabel: `${tasks.completed} of ${plural(tasks.total, "task", "tasks")} done`,
    card: "tasks",
  };
}

function journalCard(signals: PhoneThreadSignals): PhoneMicroCard | null {
  if (!signals.hasJournal) return null;
  return { id: "journal", tone: "calm", label: "", accessibilityLabel: "Journal", card: "journal" };
}

function contextCard(signals: PhoneThreadSignals): PhoneMicroCard | null {
  if (signals.contextPercent === null) return null;
  return {
    id: "context",
    tone: "calm",
    label: `${signals.contextPercent}%`,
    accessibilityLabel: `Context window ${signals.contextPercent}% used`,
    card: "context",
  };
}

/**
 * One micro card for every card the thread has in its sheet, most urgent first: questions, new
 * artifacts, working subagents, the checklist, then the journal and the context window.
 */
export function resolvePhoneMicroCards(signals: PhoneThreadSignals): PhoneMicroCard[] {
  return [
    questionsCard(signals),
    artifactsCard(signals),
    subagentsCard(signals),
    tasksCard(signals),
    journalCard(signals),
    contextCard(signals),
  ].filter((card): card is PhoneMicroCard => card !== null);
}

/**
 * Micro cards are the doors to the thread's sheet. A plain door leads the row only while the
 * thread has no micro card yet, so the sheet always has a way in.
 */
export function showsPlainThreadDoor(microCardCount: number): boolean {
  return microCardCount === 0;
}
