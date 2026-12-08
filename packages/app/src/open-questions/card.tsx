import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ListTodo, Maximize2 } from "lucide-react-native";
import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useConversationHighlight } from "./conversation-target";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { CardColumnContext } from "@/agent-stream/columns/card-column";
import { CardDisclosure } from "@/agent-stream/card-disclosure";
import { TaskCard, TaskCardAction, TaskCardHeader } from "@/agent-stream/task-card";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { taskCardStyles } from "@/agent-stream/task-card-styles";
import { CardDisclosureLayoutContext, useCardDisclosure } from "@/agent-stream/use-card-disclosure";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { ActionFooter, ActionFooterLeading } from "@/components/ui/action-footer";
import { Button } from "@/components/ui/button";
import { CountBadge } from "@/components/ui/count-badge";
import { LinkedText } from "@/components/ui/linked-text";
import { isNative, isWeb } from "@/constants/platform";
import { useReportActionError } from "@/hooks/use-action-error";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { SidebarSurfaceContext } from "@/styles/surface-backdrop";
import type { TodoEntry } from "@/types/stream";
import { formatMessageTimestamp, formatTimeAgo } from "@/utils/time";
import { QuestionAnswerControls } from "./answer-controls";
import { ExpandedOpenQuestionsModal, type ExpandedQuestionEntry } from "./expanded-modal";
import { QuestionForgeLinks } from "./forge-links";
import {
  createQuestionForgeShorthand,
  extractQuestionForgeLinks,
  resolveQuestionForgeContext,
  type QuestionForgeContext,
} from "./forge-references";
import { useVisibleInlineQuestionIds } from "./inline-visibility";
import { answeredFrom, blockedTasks, groupQuestions, type ComposedAnswer } from "./model";
import { QuestionDescription } from "./question-description";

const EMPTY_QUESTIONS: AgentQuestion[] = [];
const EMPTY_TASKS: TodoEntry[] = [];
const HEADING_ICON = <TaskCardIcon kind="question" />;

export interface AnswerInput extends ComposedAnswer {
  questionId: string;
}

export function OpenQuestionsCard({ serverId, agentId }: { serverId: string; agentId: string }) {
  const column = useContext(CardColumnContext);
  const inheritedLayout = useContext(CardDisclosureLayoutContext);
  const layout = inheritedLayout ?? (column ? "sidebar" : "inline");
  const visibleInline = useVisibleInlineQuestionIds(serverId, agentId);
  const { supported, questions, tasks, readOnly, agent, workspaces } = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      const current = session?.agentDetails.get(agentId) ?? session?.agents.get(agentId);
      return {
        supported: session?.serverInfo?.features?.agentQuestions === true,
        questions: current?.questions ?? EMPTY_QUESTIONS,
        tasks: current?.tasks ?? EMPTY_TASKS,
        readOnly: !current || current.archivedAt != null,
        agent: current,
        workspaces: session?.workspaces,
      };
    }),
  );
  const forgeContext = useMemo(
    () => resolveQuestionForgeContext(agent, workspaces),
    [agent, workspaces],
  );
  const groups = useMemo(() => groupQuestions(questions), [questions]);
  // Only suppress questions that are already visible inline when this card sits in the
  // bottom-of-conversation ("inline") dock; left and right sidebars always keep the full list.
  const open = useMemo(
    () =>
      layout === "inline" && visibleInline.size > 0
        ? groups.open.filter((question) => !visibleInline.has(question.id))
        : groups.open,
    [groups.open, layout, visibleInline],
  );
  if (!supported || open.length + groups.answered.length === 0) return null;
  return (
    <OpenQuestionsContent
      serverId={serverId}
      agentId={agentId}
      open={open}
      allOpen={groups.open}
      answered={groups.answered}
      tasks={tasks}
      readOnly={readOnly}
      forgeContext={forgeContext}
    />
  );
}

function OpenQuestionsContent({
  serverId,
  agentId,
  open,
  allOpen,
  answered,
  tasks,
  readOnly,
  forgeContext,
}: {
  serverId: string;
  agentId: string;
  open: AgentQuestion[];
  allOpen: AgentQuestion[];
  answered: AgentQuestion[];
  tasks: TodoEntry[];
  readOnly: boolean;
  forgeContext?: QuestionForgeContext | null;
}) {
  const [expanded, setExpanded] = useCardDisclosure("questions");
  const toggle = useCallback(() => setExpanded((value) => !value), [setExpanded]);
  const [modalOpen, setModalOpen] = useState(false);
  const openModal = useCallback(() => setModalOpen(true), []);
  const closeModal = useCallback(() => setModalOpen(false), []);
  // "Open" in the global card lands here with its question expanded and highlighted (#660).
  const target = useConversationHighlight(serverId, agentId);
  const focusedId = target?.kind === "question" ? target.id : null;
  useEffect(() => {
    if (focusedId) setExpanded(true);
  }, [focusedId, setExpanded]);
  const [showAnswered, setShowAnswered] = useState(false);
  const toggleAnswered = useCallback(() => setShowAnswered((value) => !value), []);
  const { canAnswer, pendingId, answer } = useQuestionAnswer(serverId, agentId, readOnly);
  const {
    supported: dismissSupported,
    canDismiss,
    pendingId: dismissingId,
    dismiss,
  } = useQuestionDismiss(serverId, agentId, readOnly);
  const modalEntries = useMemo<ExpandedQuestionEntry[]>(
    () =>
      allOpen.map((question) => ({
        key: question.id,
        serverId,
        agentId,
        question,
        tasks,
        readOnly,
        forgeContext,
        answerState: {
          canAnswer,
          pending: pendingId === question.id,
          onAnswer: answer,
        },
        dismissState: {
          supported: dismissSupported,
          canDismiss,
          pending: dismissingId === question.id,
          onDismiss: dismiss,
        },
      })),
    [
      agentId,
      allOpen,
      answer,
      canAnswer,
      canDismiss,
      dismiss,
      dismissSupported,
      dismissingId,
      forgeContext,
      pendingId,
      readOnly,
      serverId,
      tasks,
    ],
  );
  const badge = useMemo(
    () => (
      <CountBadge
        count={open.length}
        label={String(open.length)}
        accessibilityLabel={`${open.length} open questions`}
        testID="open-questions-count"
      />
    ),
    [open.length],
  );
  return (
    <>
      <SidebarSurfaceContext.Provider value>
        <TaskCard flushBody testID="open-questions-card" bodyVisible={expanded}>
          <TaskCardHeader>
            <CardDisclosure
              icon={HEADING_ICON}
              title="Open questions"
              expanded={expanded}
              onPress={toggle}
              count={badge}
              testID="open-questions-toggle"
            />
            <TaskCardAction
              iconOnly
              leftIcon={Maximize2}
              onPress={openModal}
              accessibilityLabel="Expand open questions"
              tooltipDescription="Open in full-screen focus view"
              testID="open-questions-expand"
            />
          </TaskCardHeader>
          {expanded ? (
            <View>
              {open.map((question, index) => (
                <OpenQuestion
                  key={question.id}
                  serverId={serverId}
                  question={question}
                  tasks={tasks}
                  first={index === 0}
                  canAnswer={canAnswer}
                  pending={pendingId === question.id}
                  onAnswer={answer}
                  canDismiss={canDismiss}
                  dismissing={dismissingId === question.id}
                  onDismiss={dismissSupported && !readOnly ? dismiss : undefined}
                  forgeContext={forgeContext}
                  highlighted={question.id === focusedId}
                />
              ))}
              {open.length === 0 ? (
                <Text style={[styles.muted, styles.empty, taskCardStyles.proseInset]}>
                  No questions are waiting for you.
                </Text>
              ) : null}
              {answered.length > 0 ? (
                <AnsweredQuestions
                  answered={answered}
                  visible={showAnswered}
                  onToggle={toggleAnswered}
                />
              ) : null}
            </View>
          ) : null}
        </TaskCard>
      </SidebarSurfaceContext.Provider>
      <ExpandedOpenQuestionsModal
        visible={modalOpen}
        onClose={closeModal}
        entries={modalEntries}
        answered={answered}
        initialFocusedKey={focusedId}
      />
    </>
  );
}

/**
 * Answers go to the thread that asked; one answer per thread is in flight at a time. A failed
 * answer is reported as a toast and the typed draft stays in place for a retry.
 */
export function useQuestionAnswer(serverId: string, agentId: string, readOnly: boolean) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const reportError = useReportActionError();
  const mutation = useMutation({
    mutationFn: async ({ questionId, answer, ...details }: AnswerInput) => {
      if (!client || !connected || readOnly)
        throw new Error("Reconnect to an active thread before answering.");
      return client.answerAgentQuestion(agentId, questionId, answer, details);
    },
    onError: reportError,
    retry: false,
  });
  return {
    canAnswer: connected && !readOnly && !mutation.isPending,
    pendingId: mutation.isPending ? mutation.variables?.questionId : undefined,
    answer: mutation.mutate,
  };
}

/**
 * Deletes an open question without answering or delivering a message to the thread.
 * Gated on the daemon advertising `agentQuestionDismiss`.
 */
export function useQuestionDismiss(serverId: string, agentId: string, readOnly: boolean) {
  // COMPAT(agentQuestionDismiss): added December 2026; hide/disable on older daemons.
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.agentQuestionDismiss === true,
  );
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const reportError = useReportActionError();
  const mutation = useMutation({
    mutationFn: async (questionId: string) => {
      if (!client || !connected || readOnly)
        throw new Error("Reconnect to an active thread before deleting.");
      return client.dismissAgentQuestion(agentId, questionId);
    },
    onError: reportError,
    retry: false,
  });
  return {
    supported,
    canDismiss: supported && connected && !readOnly && !mutation.isPending,
    pendingId: mutation.isPending ? mutation.variables : undefined,
    dismiss: mutation.mutateAsync,
  };
}

function DeleteQuestionModal({
  visible,
  question,
  disabled,
  loading,
  onCancel,
  onConfirm,
  testIDPrefix,
}: {
  visible: boolean;
  question: AgentQuestion;
  disabled: boolean;
  loading: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  testIDPrefix: string;
}) {
  const header = useMemo(() => ({ title: "Delete question?" }), []);
  const footer = useMemo(
    () => (
      <ActionFooter>
        <ActionFooterLeading>
          <Button
            variant="ghost"
            size="md"
            onPress={onCancel}
            testID={`${testIDPrefix}-delete-cancel-${question.id}`}
          >
            Cancel
          </Button>
        </ActionFooterLeading>
        <Button
          variant="destructive"
          size="md"
          disabled={disabled}
          loading={loading}
          onPress={onConfirm}
          testID={`${testIDPrefix}-delete-confirm-${question.id}`}
        >
          Delete question
        </Button>
      </ActionFooter>
    ),
    [disabled, loading, onCancel, onConfirm, question.id, testIDPrefix],
  );
  return (
    <AdaptiveModalSheet
      visible={visible}
      onClose={onCancel}
      header={header}
      footer={footer}
      desktopMaxWidth={440}
      testID={`${testIDPrefix}-delete-modal-${question.id}`}
    >
      <View style={styles.confirmContent}>
        <Text selectable={isNative || undefined} style={styles.confirmQuestion}>
          {question.question}
        </Text>
        <Text selectable={isNative || undefined} style={styles.confirmBody}>
          Delete this open question without answering? The thread will not receive a response.
        </Text>
      </View>
    </AdaptiveModalSheet>
  );
}

export function OpenQuestion({
  serverId,
  question,
  tasks,
  first,
  canAnswer,
  pending,
  onAnswer,
  canDismiss = false,
  dismissing = false,
  onDismiss,
  onShowTasks,
  context,
  forgeContext,
  highlighted = false,
  testIDPrefix = "open-question",
}: {
  serverId?: string;
  question: AgentQuestion;
  tasks: readonly TodoEntry[];
  first: boolean;
  canAnswer: boolean;
  pending: boolean;
  onAnswer: (input: AnswerInput) => void;
  canDismiss?: boolean;
  dismissing?: boolean;
  onDismiss?: (questionId: string) => Promise<unknown>;
  /** Where a blocked task leads; by default, this thread's Tasks card. */
  onShowTasks?: () => void;
  /** Shown above the question when it is listed outside its own thread. */
  context?: ReactNode;
  /** Optional GitHub/forge repo and active pull request context for the asking thread. */
  forgeContext?: QuestionForgeContext | null;
  /** Marks the question "Open" in the global card landed on. */
  highlighted?: boolean;
  /** Keeps test IDs unique when the same question also shows in its thread's card. */
  testIDPrefix?: string;
}) {
  const blocks = useMemo(() => blockedTasks(question, tasks), [question, tasks]);
  const forgeLinks = useMemo(
    () => extractQuestionForgeLinks(question, forgeContext),
    [question, forgeContext],
  );
  const shorthand = useMemo(() => createQuestionForgeShorthand(forgeContext), [forgeContext]);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const openDeleteConfirm = useCallback(() => setConfirmDeleteOpen(true), []);
  const closeDeleteConfirm = useCallback(() => setConfirmDeleteOpen(false), []);
  const confirmDelete = useCallback(async () => {
    if (!onDismiss) return;
    try {
      await onDismiss(question.id);
      setConfirmDeleteOpen(false);
    } catch {
      // useQuestionDismiss reports the error toast; leave the modal open for retry or cancel.
    }
  }, [onDismiss, question.id]);
  const answer = useCallback(
    (composed: ComposedAnswer) => onAnswer({ questionId: question.id, ...composed }),
    [onAnswer, question.id],
  );
  const askedAt = new Date(question.askedAt);
  const defaultAt = question.defaultAppliesAfter
    ? formatMessageTimestamp(new Date(question.defaultAppliesAfter))
    : null;
  return (
    <View
      style={[
        styles.question,
        taskCardStyles.proseInset,
        !first && taskCardStyles.separator,
        highlighted && styles.highlighted,
      ]}
      testID={`${testIDPrefix}-${question.id}`}
      accessibilityState={highlighted ? HIGHLIGHTED_STATE : undefined}
    >
      {context}
      <LinkedText selectable={isNative || undefined} style={styles.title} shorthand={shorthand}>
        {question.question}
      </LinkedText>
      <QuestionForgeLinks links={forgeLinks} testIDPrefix={testIDPrefix} />
      <QuestionDescription
        why={question.why}
        shorthand={shorthand}
        testID={`${testIDPrefix}-why-${question.id}`}
      />
      {blocks.length > 0 ? (
        <BlockedTasks blocks={blocks} onShowTasks={onShowTasks} testIDPrefix={testIDPrefix} />
      ) : null}
      <Text selectable={isNative || undefined} style={styles.meta}>
        {`Asked ${formatTimeAgo(askedAt)}`}
        {defaultAt ? ` · Recommended default applies after ${defaultAt}` : ""}
      </Text>
      <QuestionAnswerControls
        serverId={serverId}
        question={question}
        canAnswer={canAnswer}
        pending={pending}
        onAnswer={answer}
        canDismiss={canDismiss}
        dismissing={dismissing}
        onRequestDismiss={onDismiss ? openDeleteConfirm : undefined}
        shorthand={shorthand}
        testIDPrefix={testIDPrefix}
      />
      {onDismiss ? (
        <DeleteQuestionModal
          visible={confirmDeleteOpen}
          question={question}
          disabled={!canDismiss || pending || dismissing}
          loading={dismissing}
          onCancel={closeDeleteConfirm}
          onConfirm={confirmDelete}
          testIDPrefix={testIDPrefix}
        />
      ) : null}
    </View>
  );
}

function BlockedTasks({
  blocks,
  onShowTasks,
  testIDPrefix,
}: {
  blocks: { id: string; text: string }[];
  onShowTasks?: () => void;
  testIDPrefix: string;
}) {
  const [, setTasksExpanded] = useCardDisclosure("tasks");
  const expandTasks = useCallback(() => setTasksExpanded(true), [setTasksExpanded]);
  const showTasks = onShowTasks ?? expandTasks;
  return (
    <View style={styles.blocks}>
      <Text style={styles.blocksLabel}>Blocks</Text>
      {blocks.map((task) => (
        <Button
          key={task.id}
          variant="outline"
          size="md"
          leftIcon={ListTodo}
          onPress={showTasks}
          accessibilityHint={onShowTasks ? "Opens the thread" : "Opens the Tasks card"}
          testID={`${testIDPrefix}-task-${task.id}`}
        >
          {task.text}
        </Button>
      ))}
    </View>
  );
}

export function AnsweredQuestions({
  answered,
  visible,
  onToggle,
}: {
  answered: readonly AgentQuestion[];
  visible: boolean;
  onToggle: () => void;
}) {
  return (
    <View style={styles.answered}>
      <Button
        variant="ghost"
        size="md"
        leftIcon={visible ? ChevronDown : ChevronRight}
        onPress={onToggle}
        style={styles.answeredToggle}
        aria-expanded={visible}
        testID="open-questions-answered-toggle"
      >
        {`Answered (${answered.length})`}
      </Button>
      {visible
        ? answered.map((question) => (
            <View
              key={question.id}
              style={[styles.question, taskCardStyles.proseInset]}
              testID={`answered-question-${question.id}`}
            >
              <LinkedText selectable={isNative || undefined} style={styles.answeredTitle}>
                {question.question}
              </LinkedText>
              <Text selectable={isNative || undefined} style={styles.muted}>
                <Text style={styles.label}>Answer: </Text>
                <LinkedText>{question.answer}</LinkedText>
              </Text>
              {question.answeredAt ? (
                <Text selectable={isNative || undefined} style={styles.meta}>
                  {answeredMeta(question)}
                </Text>
              ) : null}
            </View>
          ))
        : null}
    </View>
  );
}

function answeredMeta(question: AgentQuestion): string {
  const when = `Answered ${formatTimeAgo(new Date(question.answeredAt ?? question.askedAt))}`;
  const source = answeredFrom(question.answeredBy);
  const answered = source ? `${when} from ${source}` : when;
  // Delivery is recorded when the thread receives the answer, not when it is saved.
  return question.answerDeliveredAt ? answered : `${answered}. Queued for the thread`;
}

const HIGHLIGHTED_STATE = { selected: true };

const styles = StyleSheet.create((theme) => ({
  question: { gap: theme.spacing[1.5], paddingVertical: theme.spacing[2] },
  highlighted: { backgroundColor: theme.colors.accentSubtle },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  // Every line in this card is something the owner needs to read, so none of it is small print.
  answeredTitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  meta: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.base,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  blocksLabel: { color: theme.colors.foregroundExtraMuted, fontSize: theme.fontSize.base },
  label: { color: theme.colors.foregroundMuted, fontWeight: theme.fontWeight.medium },
  empty: { paddingVertical: theme.spacing[2] },
  blocks: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  answered: { paddingTop: theme.spacing[1], alignItems: "flex-start" },
  answeredToggle: { marginLeft: theme.spacing[1] },
  confirmContent: { gap: theme.spacing[2] },
  confirmQuestion: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  confirmBody: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    lineHeight: 20,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
}));
