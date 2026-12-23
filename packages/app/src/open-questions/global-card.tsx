import { router } from "expo-router";
import { ArrowUpRight, Maximize2 } from "lucide-react-native";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Text, View, type GestureResponderEvent, type LayoutChangeEvent } from "react-native";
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
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative, isWeb } from "@/constants/platform";
import { selectPendingArchiveAgentIds, usePendingArchiveState } from "@/hooks/use-archive-agent";
import { useHosts } from "@/runtime/host-runtime";
import { useShallow } from "zustand/shallow";
import { usePanelStore } from "@/stores/panel-store";
import { SUPPORTING_CARD_DEFAULTS } from "@/stores/panel-store/state";
import { useSessionStore } from "@/stores/session-store";
import { ArtifactLinkProvider } from "@/previews/inline-artifact";
import { hoverStyle } from "@/styles/hover";
import type { Theme } from "@/styles/theme";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { openConversationTarget } from "./conversation-target";
import { OpenQuestion, useQuestionAnswer, useQuestionDismiss } from "./card";
import { ExpandedOpenQuestionsModal, type ExpandedQuestionEntry } from "./expanded-modal";
import { clearQuestionFocusRequest, useQuestionFocusRequest } from "./focus-request";
import { ApprovalItem } from "./approval-item";
import {
  collectGlobalOpenQuestions,
  collectThreadApprovals,
  collectThreadQuestions,
  globalOpenQuestionCount,
  selectNextGlobalQuestionTarget,
  type NextGlobalQuestionTarget,
  type QuestionHostInput,
  type ThreadApproval,
  type ThreadQuestions,
} from "./global-model";
import { InstallationUpdateItem, useInstallationUpdate } from "./installation-update";
import { onGlobalQuestionsExpanded, onGoToThreadFromGlobal } from "./single-slot";

const HEADING_ICON = <TaskCardIcon kind="question" size={14} />;
const ThemedMaximize = withUnistyles(Maximize2);
const ThemedArrowUpRight = withUnistyles(ArrowUpRight);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * 1-click quick pill rendered as a DOM sibling (never nested inside another button).
 * Jumps directly to the oldest-waiting FIFO question thread and opens its thread question card.
 */
function SidebarNextQuestionPill({
  target,
  onPress,
}: {
  target: NextGlobalQuestionTarget;
  onPress: () => void;
}) {
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation?.();
      onPress();
    },
    [onPress],
  );
  const label = target.kind === "question" ? "Open next question" : "Open next approval";
  const pillStyle = useMemo(() => [styles.nextQuestionPill, styles.nextQuestionPillHoverable], []);
  return (
    <Tooltip enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <PressHighlight
          onPress={handlePress}
          style={pillStyle}
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${target.threadTitle}`}
          testID="global-open-questions-next"
        >
          <Text style={styles.nextQuestionPillText} numberOfLines={1}>
            Next
          </Text>
          {isWeb ? (
            <ArrowUpRight size={11} color="currentColor" />
          ) : (
            <ThemedArrowUpRight size={11} uniProps={mutedIcon} />
          )}
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent side="top" offset={6}>
        <TooltipText label={label} description={`${target.threadTitle} — ${target.summary}`} />
      </TooltipContent>
    </Tooltip>
  );
}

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
export function useThreadQuestions(): ThreadQuestions[] {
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
export function useThreadApprovals(): ThreadApproval[] {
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
      onGoToThreadFromGlobal();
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

/**
 * Every waiting question, oldest first across threads, and the waiting approvals, as the
 * All open questions modal and the full-page view show them.
 */
export function useGlobalOpenQuestionsFeed(onBeforeNavigate?: () => void): {
  entries: ExpandedQuestionEntry[];
  approvals: ThreadApproval[];
  approvalsContent: ReactNode;
} {
  const threads = useThreadQuestions();
  const approvals = useThreadApprovals();
  const beforeNavigate = useCallback(() => onBeforeNavigate?.(), [onBeforeNavigate]);
  return useOpenQuestionEntries(threads, approvals, beforeNavigate);
}

function useOpenQuestionEntries(
  threads: readonly ThreadQuestions[],
  approvals: ThreadApproval[],
  beforeNavigate: () => void,
): { entries: ExpandedQuestionEntry[]; approvals: ThreadApproval[]; approvalsContent: ReactNode } {
  const entries = useMemo<ExpandedQuestionEntry[]>(
    () =>
      collectGlobalOpenQuestions(threads).map(({ key, thread, question }) => {
        const origin = [thread.projectLabel, thread.hostLabel].filter(Boolean).join(" · ");
        return {
          key,
          serverId: thread.serverId,
          agentId: thread.agentId,
          question,
          tasks: thread.tasks,
          readOnly: false,
          forgeContext: thread.forgeContext,
          onShowTasks: () => {
            beforeNavigate();
            navigateToAgent({ serverId: thread.serverId, agentId: thread.agentId });
          },
          context: (
            <ModalQuestionContext
              thread={thread}
              question={question}
              origin={origin}
              onBeforeNavigate={beforeNavigate}
            />
          ),
          searchContext: `${thread.threadTitle} ${origin}`,
          railSubtitle: [thread.threadTitle, thread.projectLabel].filter(Boolean).join(" · "),
        };
      }),
    [beforeNavigate, threads],
  );
  const approvalsContent = useMemo(
    () =>
      approvals.length > 0 ? (
        <View style={styles.modalApprovals}>
          {approvals.map((approval, index) => (
            <ArtifactLinkProvider
              key={approval.key}
              serverId={approval.serverId}
              agentId={approval.agentId}
              lazy
            >
              <ApprovalItem
                approval={approval}
                first={index === 0}
                onBeforeNavigate={beforeNavigate}
              />
            </ArtifactLinkProvider>
          ))}
        </View>
      ) : null,
    [approvals, beforeNavigate],
  );
  return { entries, approvals, approvalsContent };
}

/** Opens the full-page Open questions view from the modal header. */
function FullPageQuestionsButton({ onPress }: { onPress: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      onPress={onPress}
      accessibilityLabel="Open all open questions as a full page"
      testID="global-open-questions-full-page"
    >
      Full page
    </Button>
  );
}

/** The All open questions modal over the global list, optionally opened on one question. */
function GlobalOpenQuestionsModal({
  threads,
  approvals,
  visible,
  onClose,
  onBeforeNavigate,
  initialFocusedKey,
}: {
  threads: readonly ThreadQuestions[];
  approvals: ThreadApproval[];
  visible: boolean;
  onClose: () => void;
  onBeforeNavigate?: () => void;
  initialFocusedKey?: string | null;
}) {
  const beforeModalNavigate = useCallback(() => {
    onClose();
    onBeforeNavigate?.();
  }, [onBeforeNavigate, onClose]);
  const { entries, approvalsContent } = useOpenQuestionEntries(
    threads,
    approvals,
    beforeModalNavigate,
  );
  const openFullPage = useCallback(() => {
    beforeModalNavigate();
    router.navigate("/questions");
  }, [beforeModalNavigate]);
  const headerActions = useMemo(
    () => <FullPageQuestionsButton onPress={openFullPage} />,
    [openFullPage],
  );
  return (
    <ExpandedOpenQuestionsModal
      visible={visible}
      onClose={onClose}
      title="All open questions"
      entries={entries}
      leadingContent={approvalsContent}
      leadingCount={approvals.length}
      initialFocusedKey={initialFocusedKey}
      headerActions={headerActions}
      testID="global-open-questions-modal"
    />
  );
}

function RequestedQuestionModalBody({ focusedKey }: { focusedKey: string }) {
  const threads = useThreadQuestions();
  const approvals = useThreadApprovals();
  return (
    <GlobalOpenQuestionsModal
      threads={threads}
      approvals={approvals}
      visible
      onClose={clearQuestionFocusRequest}
      initialFocusedKey={focusedKey}
    />
  );
}

/**
 * Opens All open questions on the question a notification tap named. Mounted at the app root,
 * because the sidebar card is not rendered on every screen. The list is read only while open.
 */
export function RequestedQuestionModal() {
  const requestedKey = useQuestionFocusRequest((state) => state.requestedKey);
  return requestedKey ? <RequestedQuestionModalBody focusedKey={requestedKey} /> : null;
}

export function GlobalOpenQuestionsCard({ onBeforeNavigate }: { onBeforeNavigate?: () => void }) {
  const threads = useThreadQuestions();
  const approvals = useThreadApprovals();
  const update = useInstallationUpdate();
  const { setTrailingContentShown, reportTrailingContentHeight } =
    useContext(GlobalCardLayoutContext);
  const measureUpdate = useCallback(
    (event: LayoutChangeEvent) => reportTrailingContentHeight(event.nativeEvent.layout.height),
    [reportTrailingContentHeight],
  );
  const hasUpdate = Boolean(update);
  useLayoutEffect(() => {
    setTrailingContentShown(hasUpdate);
    return () => setTrailingContentShown(false);
  }, [hasUpdate, setTrailingContentShown]);
  const count = globalOpenQuestionCount(threads, approvals);
  const isCompact = useIsCompactFormFactor();
  const globalExpanded = usePanelStore(
    (state) =>
      state.supportingCardExpanded.globalQuestions ?? SUPPORTING_CARD_DEFAULTS.globalQuestions,
  );
  const prevGlobalExpandedRef = useRef<boolean | null>(null);
  // Desktop: opening this card closes the thread's question card, so only one stays open.
  useEffect(() => {
    const previous = prevGlobalExpandedRef.current;
    prevGlobalExpandedRef.current = globalExpanded;
    if (previous === false && globalExpanded) {
      onGlobalQuestionsExpanded({ isCompact });
    }
  }, [globalExpanded, isCompact]);
  const [modalOpen, setModalOpen] = useState(false);
  const openModal = useCallback(() => setModalOpen(true), []);
  const closeModal = useCallback(() => setModalOpen(false), []);
  // The oldest waiting question across threads, or else the first waiting approval.
  const openQuestions = useMemo(() => collectGlobalOpenQuestions(threads), [threads]);
  // The full view is for answering questions, so it is offered only while one is waiting.
  const hasQuestions = openQuestions.length > 0;
  const nextTarget = useMemo(
    () => selectNextGlobalQuestionTarget(openQuestions, approvals),
    [openQuestions, approvals],
  );
  const openNextQuestion = useCallback(() => {
    if (!nextTarget) return;
    onGoToThreadFromGlobal();
    onBeforeNavigate?.();
    openConversationTarget(
      {
        serverId: nextTarget.serverId,
        agentId: nextTarget.agentId,
        kind: nextTarget.kind,
        id: nextTarget.id,
        seq: nextTarget.seq,
        epoch: nextTarget.epoch,
      },
      navigateToAgent,
    );
  }, [nextTarget, onBeforeNavigate]);
  const headerActions = useMemo(
    () => (
      <>
        {nextTarget ? (
          <SidebarNextQuestionPill target={nextTarget} onPress={openNextQuestion} />
        ) : null}
        {hasQuestions ? <SidebarExpandQuestionsButton onPress={openModal} /> : null}
      </>
    ),
    [hasQuestions, nextTarget, openNextQuestion, openModal],
  );
  if (count === 0 && !update) return null;
  return (
    <>
      {count > 0 ? (
        <>
          <GlobalCard
            kind="globalQuestions"
            title="Questions"
            icon={HEADING_ICON}
            count={count}
            countLabel={
              approvals.length > 0
                ? `${count} open questions and approvals across all threads`
                : `${count} open ${count === 1 ? "question" : "questions"} across all threads`
            }
            actions={headerActions}
            testID="global-open-questions-card"
          >
            {approvals.map((approval, index) => (
              <ArtifactLinkProvider
                key={approval.key}
                serverId={approval.serverId}
                agentId={approval.agentId}
                lazy
              >
                <ApprovalItem
                  approval={approval}
                  first={index === 0}
                  onBeforeNavigate={onBeforeNavigate}
                />
              </ArtifactLinkProvider>
            ))}
            {threads.map((thread, index) => (
              <ThreadQuestionGroup
                key={thread.key}
                thread={thread}
                first={index === 0 && approvals.length === 0}
                onBeforeNavigate={onBeforeNavigate}
              />
            ))}
          </GlobalCard>
          <GlobalOpenQuestionsModal
            threads={threads}
            approvals={approvals}
            visible={modalOpen}
            onClose={closeModal}
            onBeforeNavigate={onBeforeNavigate}
          />
        </>
      ) : null}
      {update ? (
        // The card keeps its full height and reports it, so the sections above give up that
        // room instead of running underneath it.
        <View style={styles.trailingUpdate} onLayout={measureUpdate}>
          <InstallationUpdateItem {...update} onBeforeNavigate={onBeforeNavigate} />
        </View>
      ) : null}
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
    <ArtifactLinkProvider serverId={thread.serverId} agentId={thread.agentId} lazy>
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
    </ArtifactLinkProvider>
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
  nextQuestionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    height: 22,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.controlBorder,
    backgroundColor: theme.colors.surface2,
    flexShrink: 0,
  },
  nextQuestionPillHoverable: hoverStyle({
    borderColor: theme.colors.controlBorderAccent,
    backgroundColor: theme.colors.surface3,
  }),
  nextQuestionPillText: {
    color: theme.colors.foreground,
    fontSize: 11,
    fontWeight: theme.fontWeight.medium,
  },
  trailingUpdate: { flexShrink: 0 },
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
    borderColor: theme.colors.controlBorder,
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
      backgroundColor: theme.colors.hoverFill,
      color: theme.colors.foreground,
    },
    { color: theme.colors.foregroundMuted },
  ),
}));
