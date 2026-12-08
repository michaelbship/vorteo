import { ArrowUpRight, Maximize2 } from "lucide-react-native";
import { useCallback, useContext, useLayoutEffect, useMemo, useState } from "react";
import { Text, View, type GestureResponderEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { taskCardStyles } from "@/agent-stream/task-card-styles";
import {
  GlobalCard,
  GlobalCardLayoutContext,
  sectionDividerBleedStyle,
  useSectionDividerBleed,
} from "@/components/sidebar/global-card-shell";
import { useSidebarActionSize } from "@/components/sidebar/use-sidebar-action-size";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { isNative, isWeb } from "@/constants/platform";
import { selectPendingArchiveAgentIds, usePendingArchiveState } from "@/hooks/use-archive-agent";
import { useHosts } from "@/runtime/host-runtime";
import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import { hoverStyle } from "@/styles/hover";
import type { Theme } from "@/styles/theme";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { openConversationTarget } from "./conversation-target";
import { OpenQuestion, useQuestionAnswer, useQuestionDismiss } from "./card";
import { ExpandedOpenQuestionsModal, type ExpandedQuestionEntry } from "./expanded-modal";
import { ApprovalItem } from "./approval-item";
import {
  collectThreadApprovals,
  collectThreadQuestions,
  globalOpenQuestionCount,
  type QuestionHostInput,
  type ThreadApproval,
  type ThreadQuestions,
} from "./global-model";
import { InstallationUpdateItem, useInstallationUpdate } from "./installation-update";
import {
  InstructionRequestEntry,
  useWaitingInstructionRequests,
} from "./instruction-request-entry";

const HEADING_ICON = <TaskCardIcon kind="question" size={14} />;
const ThemedMaximize = withUnistyles(Maximize2);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/** Compact sidebar-row icon action matching the New Workspace / Focus buttons above. */
function SidebarExpandQuestionsButton({ onPress }: { onPress: () => void }) {
  const actionSize = useSidebarActionSize();
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation?.();
      onPress();
    },
    [onPress],
  );
  const buttonStyle = useMemo(
    () => [styles.expandActionButton, actionSize, styles.expandActionButtonHoverable],
    [actionSize],
  );
  return (
    <Tooltip enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <PressHighlight
          onPress={handlePress}
          style={buttonStyle}
          accessibilityRole="button"
          accessibilityLabel="Expand all open questions"
          testID="global-open-questions-expand"
        >
          {isWeb ? (
            <Maximize2 size={14} color="currentColor" />
          ) : (
            <ThemedMaximize size={14} uniProps={mutedIcon} />
          )}
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent side="top" offset={6}>
        <TooltipText
          label="Expand all open questions"
          description="Open in full-screen focus view"
        />
      </TooltipContent>
    </Tooltip>
  );
}

type SessionState = ReturnType<typeof useSessionStore.getState>;
type HostSession = NonNullable<SessionState["sessions"][string]>;
/** Per question-enabled host: its id, agents and workspaces, flattened for a shallow compare. */
type HostQuestionSources = Array<string | HostSession["agents"] | HostSession["workspaces"]>;

// Stream events rewrite the session store many times a second without touching agents or
// workspaces, so the card selects only those maps; an unchanged list keeps the card still.
function selectQuestionSources(state: SessionState): HostQuestionSources {
  const sources: HostQuestionSources = [];
  for (const [serverId, session] of Object.entries(state.sessions)) {
    if (!session?.serverInfo?.features?.agentQuestions) continue;
    sources.push(serverId, session.agents, session.workspaces);
  }
  return sources;
}

/** Every thread's waiting questions on every connected host, answerable without opening it. */
function useThreadQuestions(): ThreadQuestions[] {
  const sources = useSessionStore(useShallow(selectQuestionSources));
  const hosts = useHosts();
  const pending = usePendingArchiveState();
  return useMemo(() => {
    const labels = new Map(hosts.map((host) => [host.serverId, host.label]));
    const inputs: QuestionHostInput[] = [];
    for (let index = 0; index < sources.length; index += 3) {
      const serverId = sources[index] as string;
      inputs.push({
        serverId,
        hostLabel: labels.get(serverId) ?? serverId,
        agents: (sources[index + 1] as HostSession["agents"]).values(),
        workspaces: sources[index + 2] as HostSession["workspaces"],
        pendingArchive: selectPendingArchiveAgentIds(pending, serverId),
      });
    }
    return collectThreadQuestions(inputs);
  }, [hosts, pending, sources]);
}

// Hosts that record who created each thread; only their approvals can be routed to the owner.
function selectApprovalSources(state: SessionState): HostQuestionSources {
  const sources: HostQuestionSources = [];
  for (const [serverId, session] of Object.entries(state.sessions)) {
    if (!session?.serverInfo?.features?.agentCreatedBy) continue;
    sources.push(serverId, session.agents, session.workspaces);
  }
  return sources;
}

/** Tool approvals no supervising thread can answer, on every connected host (#659). */
function useThreadApprovals(): ThreadApproval[] {
  const sources = useSessionStore(useShallow(selectApprovalSources));
  const hosts = useHosts();
  const pending = usePendingArchiveState();
  return useMemo(() => {
    const labels = new Map(hosts.map((host) => [host.serverId, host.label]));
    const inputs: QuestionHostInput[] = [];
    for (let index = 0; index < sources.length; index += 3) {
      const serverId = sources[index] as string;
      inputs.push({
        serverId,
        hostLabel: labels.get(serverId) ?? serverId,
        agents: (sources[index + 1] as HostSession["agents"]).values(),
        workspaces: sources[index + 2] as HostSession["workspaces"],
        pendingArchive: selectPendingArchiveAgentIds(pending, serverId),
        approvalsSupported: true,
      });
    }
    return collectThreadApprovals(inputs);
  }, [hosts, pending, sources]);
}

function ModalQuestionContext({
  thread,
  question,
  origin,
  onBeforeNavigate,
}: {
  thread: ThreadQuestions;
  question: AgentQuestion;
  origin: string;
  onBeforeNavigate: () => void;
}) {
  const openInThread = useCallback(
    (target: AgentQuestion) => {
      onBeforeNavigate();
      openConversationTarget(
        {
          serverId: thread.serverId,
          agentId: thread.agentId,
          kind: "question",
          id: target.id,
          seq: target.askedSeq ?? null,
          epoch: target.askedEpoch ?? null,
        },
        navigateToAgent,
      );
    },
    [onBeforeNavigate, thread.agentId, thread.serverId],
  );
  return (
    <QuestionContext
      question={question}
      threadTitle={thread.threadTitle}
      origin={origin}
      onOpen={openInThread}
    />
  );
}

/** The card's count for screen readers, naming what it holds besides questions. */
function openQuestionsCountLabel(count: number, approvals: number, instructionChanges: number) {
  if (instructionChanges > 0)
    return `${count} waiting for you, including ${instructionChanges} agent instruction ${instructionChanges === 1 ? "change" : "changes"}`;
  if (approvals > 0) return `${count} open questions and approvals across all threads`;
  return `${count} open ${count === 1 ? "question" : "questions"} across all threads`;
}

export function GlobalOpenQuestionsCard({ onBeforeNavigate }: { onBeforeNavigate?: () => void }) {
  const threads = useThreadQuestions();
  const approvals = useThreadApprovals();
  const update = useInstallationUpdate();
  const instructions = useWaitingInstructionRequests();
  const { setTrailingContentShown } = useContext(GlobalCardLayoutContext);
  const hasTrailing = Boolean(update);
  useLayoutEffect(() => {
    setTrailingContentShown(hasTrailing);
    return () => setTrailingContentShown(false);
  }, [hasTrailing, setTrailingContentShown]);
  const instructionCount = instructions?.requests.length ?? 0;
  const count = globalOpenQuestionCount(threads, approvals, instructionCount);
  const [modalOpen, setModalOpen] = useState(false);
  const openModal = useCallback(() => setModalOpen(true), []);
  const closeModal = useCallback(() => setModalOpen(false), []);
  const beforeModalNavigate = useCallback(() => {
    setModalOpen(false);
    onBeforeNavigate?.();
  }, [onBeforeNavigate]);
  const modalEntries = useMemo<ExpandedQuestionEntry[]>(() => {
    const items: ExpandedQuestionEntry[] = [];
    for (const thread of threads) {
      const origin = [thread.projectLabel, thread.hostLabel].filter(Boolean).join(" · ");
      const railSubtitle = [thread.threadTitle, thread.projectLabel].filter(Boolean).join(" · ");
      const showTasks = () => {
        beforeModalNavigate();
        navigateToAgent({ serverId: thread.serverId, agentId: thread.agentId });
      };
      for (const question of thread.questions) {
        items.push({
          key: `${thread.key}:${question.id}`,
          serverId: thread.serverId,
          agentId: thread.agentId,
          question,
          tasks: thread.tasks,
          readOnly: false,
          forgeContext: thread.forgeContext,
          onShowTasks: showTasks,
          context: (
            <ModalQuestionContext
              thread={thread}
              question={question}
              origin={origin}
              onBeforeNavigate={beforeModalNavigate}
            />
          ),
          searchContext: `${thread.threadTitle} ${origin}`,
          railSubtitle,
        });
      }
    }
    return items;
  }, [beforeModalNavigate, threads]);
  const modalApprovals = useMemo(
    () =>
      approvals.length > 0 || instructions ? (
        <View style={styles.modalApprovals}>
          {instructions ? (
            <InstructionRequestEntry {...instructions} onBeforeNavigate={beforeModalNavigate} />
          ) : null}
          {approvals.map((approval, index) => (
            <ApprovalItem
              key={approval.key}
              approval={approval}
              first={index === 0 && !instructions}
              onBeforeNavigate={beforeModalNavigate}
            />
          ))}
        </View>
      ) : null,
    [approvals, beforeModalNavigate, instructions],
  );
  const headerActions = useMemo(
    () => <SidebarExpandQuestionsButton onPress={openModal} />,
    [openModal],
  );
  if (count === 0 && !update) return null;
  return (
    <>
      {count > 0 ? (
        <>
          <GlobalCard
            kind="globalQuestions"
            title="Open questions"
            icon={HEADING_ICON}
            count={count}
            countLabel={openQuestionsCountLabel(count, approvals.length, instructionCount)}
            actions={headerActions}
            testID="global-open-questions-card"
          >
            {instructions ? (
              <InstructionRequestEntry {...instructions} onBeforeNavigate={onBeforeNavigate} />
            ) : null}
            {approvals.map((approval, index) => (
              <ApprovalItem
                key={approval.key}
                approval={approval}
                first={index === 0 && !instructions}
                onBeforeNavigate={onBeforeNavigate}
              />
            ))}
            {threads.map((thread, index) => (
              <ThreadQuestionGroup
                key={thread.key}
                thread={thread}
                first={index === 0 && approvals.length === 0 && !instructions}
                onBeforeNavigate={onBeforeNavigate}
              />
            ))}
          </GlobalCard>
          <ExpandedOpenQuestionsModal
            visible={modalOpen}
            onClose={closeModal}
            title="All open questions"
            entries={modalEntries}
            leadingContent={modalApprovals}
            leadingCount={approvals.length + (instructions ? 1 : 0)}
            testID="global-open-questions-modal"
          />
        </>
      ) : null}
      {update ? <InstallationUpdateItem {...update} onBeforeNavigate={onBeforeNavigate} /> : null}
    </>
  );
}

function ThreadQuestionGroup({
  thread,
  first,
  onBeforeNavigate,
}: {
  thread: ThreadQuestions;
  first: boolean;
  onBeforeNavigate?: () => void;
}) {
  const bleed = useSectionDividerBleed();
  const { canAnswer, pendingId, answer } = useQuestionAnswer(
    thread.serverId,
    thread.agentId,
    false,
  );
  const {
    supported: dismissSupported,
    canDismiss,
    pendingId: dismissingId,
    dismiss,
  } = useQuestionDismiss(thread.serverId, thread.agentId, false);
  const showTasks = useCallback(() => {
    onBeforeNavigate?.();
    navigateToAgent({ serverId: thread.serverId, agentId: thread.agentId });
  }, [onBeforeNavigate, thread.agentId, thread.serverId]);
  // Each question opens its thread where it was asked, not at the latest message (#660).
  const openQuestion = useCallback(
    (question: AgentQuestion) => {
      onBeforeNavigate?.();
      openConversationTarget(
        {
          serverId: thread.serverId,
          agentId: thread.agentId,
          kind: "question",
          id: question.id,
          seq: question.askedSeq ?? null,
          epoch: question.askedEpoch ?? null,
        },
        navigateToAgent,
      );
    },
    [onBeforeNavigate, thread.agentId, thread.serverId],
  );
  const origin = [thread.projectLabel, thread.hostLabel].filter(Boolean).join(" · ");
  return (
    <View
      style={!first && [taskCardStyles.separator, sectionDividerBleedStyle(bleed)]}
      testID={`global-open-questions-thread-${thread.agentId}`}
    >
      {thread.questions.map((question, index) => (
        <GlobalQuestion
          key={question.id}
          serverId={thread.serverId}
          question={question}
          tasks={thread.tasks}
          first={index === 0}
          canAnswer={canAnswer}
          pending={pendingId === question.id}
          onAnswer={answer}
          canDismiss={canDismiss}
          dismissing={dismissingId === question.id}
          onDismiss={dismissSupported ? dismiss : undefined}
          onShowTasks={showTasks}
          forgeContext={thread.forgeContext}
          threadTitle={thread.threadTitle}
          origin={index === 0 ? origin : ""}
          onOpen={openQuestion}
        />
      ))}
    </View>
  );
}

/** One question in the global card, with its thread and its own "Open". */
function GlobalQuestion({
  threadTitle,
  origin,
  onOpen,
  ...props
}: Omit<Parameters<typeof OpenQuestion>[0], "context" | "testIDPrefix"> & {
  threadTitle: string;
  origin: string;
  onOpen: (question: AgentQuestion) => void;
}) {
  const context = useMemo(
    () => (
      <QuestionContext
        question={props.question}
        threadTitle={threadTitle}
        origin={origin}
        onOpen={onOpen}
      />
    ),
    [onOpen, origin, props.question, threadTitle],
  );
  return <OpenQuestion {...props} context={context} testIDPrefix="global-open-question" />;
}

/** The thread a question came from, and "Open", which lands on that question in the thread. */
function QuestionContext({
  question,
  threadTitle,
  origin,
  onOpen,
}: {
  question: AgentQuestion;
  threadTitle: string;
  origin: string;
  onOpen: (question: AgentQuestion) => void;
}) {
  const open = useCallback(() => onOpen(question), [onOpen, question]);
  return (
    <View style={styles.origin}>
      <View style={styles.originText}>
        <Text selectable={isNative || undefined} style={styles.thread} numberOfLines={1}>
          {threadTitle}
        </Text>
        {origin ? (
          <Text selectable={isNative || undefined} style={styles.project} numberOfLines={1}>
            {origin}
          </Text>
        ) : null}
      </View>
      <Button
        variant="ghost"
        size="md"
        leftIcon={ArrowUpRight}
        onPress={open}
        accessibilityLabel={`Open this question in ${threadTitle}`}
        testID={`global-open-question-open-${question.id}`}
      >
        Open
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  origin: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  originText: { flex: 1, minWidth: 0 },
  thread: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  project: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.base,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  modalApprovals: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    overflow: "hidden",
  },
  // Matches `projectIconActionButton` in sidebar-workspace-list.tsx (24x24 desktop, 44x44 touch).
  expandActionButton: {
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  expandActionButtonHoverable: hoverStyle(
    {
      backgroundColor: theme.colors.surface2,
      color: theme.colors.foreground,
    },
    { color: theme.colors.foregroundMuted },
  ),
}));
