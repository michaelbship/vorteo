import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { ChevronDown, ChevronRight, MessageCircleQuestion } from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { LinkedText } from "@/components/ui/linked-text";
import { PressHighlight } from "@/components/ui/press-highlight";
import { isNative, isWeb } from "@/constants/platform";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import type { TodoEntry } from "@/types/stream";
import { formatTimeAgo } from "@/utils/time";
import { OpenQuestion, useQuestionAnswer, useQuestionDismiss } from "./card";
import { useConversationHighlight } from "./conversation-target";
import { resolveQuestionForgeContext } from "./forge-references";
import { inlineVisibilityThreadKey, useInlineQuestionVisibilityStore } from "./inline-visibility";

const EMPTY_QUESTIONS: AgentQuestion[] = [];
const EMPTY_TASKS: TodoEntry[] = [];
const ThemedQuestionIcon = withUnistyles(MessageCircleQuestion);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);
const accentIcon = (theme: Theme) => ({ color: theme.colors.accent });
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * Renders an Open Question inline in the conversation stream at the position where it was asked.
 * Open questions (and the question explicitly opened from the sidebar) render expanded with
 * interactive options and clickable preview media tiles; answered questions collapse cleanly
 * into a 1-2 line summary row unless expanded, keeping long threads fast.
 */
export const InlineTimelineQuestion = memo(function InlineTimelineQuestion({
  serverId,
  agentId,
  questionId,
  children,
}: {
  serverId: string;
  agentId: string;
  questionId: string;
  children?: ReactNode;
}) {
  const { question, tasks, readOnly, agent, workspaces } = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      const current = session?.agentDetails.get(agentId) ?? session?.agents.get(agentId);
      const questions = current?.questions ?? EMPTY_QUESTIONS;
      return {
        question: questions.find((item) => item.id === questionId) ?? null,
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
  const highlight = useConversationHighlight(serverId, agentId);
  const highlighted = highlight?.kind === "question" && highlight.id === questionId;
  const [expandedAnswered, setExpandedAnswered] = useState(false);
  const toggleAnswered = useCallback(() => setExpandedAnswered((v) => !v), []);
  const { canAnswer, pendingId, answer } = useQuestionAnswer(serverId, agentId, readOnly);
  const {
    supported: dismissSupported,
    canDismiss,
    pendingId: dismissingId,
    dismiss,
  } = useQuestionDismiss(serverId, agentId, readOnly);
  const containerRef = useRef<View>(null);

  // Report viewport visibility for open questions so the bottom-docked card can avoid
  // duplicating a question that is already visible right above it.
  const isOpen = question?.status === "open";
  useEffect(() => {
    if (!isOpen) return;
    const threadKey = inlineVisibilityThreadKey(serverId, agentId);
    const store = useInlineQuestionVisibilityStore.getState();
    if (!isWeb || typeof IntersectionObserver === "undefined") {
      store.setVisible(threadKey, questionId, true);
      return () => {
        useInlineQuestionVisibilityStore.getState().setVisible(threadKey, questionId, false);
      };
    }
    const node = containerRef.current as unknown as Element | null;
    if (!node || typeof node.getBoundingClientRect !== "function") {
      store.setVisible(threadKey, questionId, true);
      return () => {
        useInlineQuestionVisibilityStore.getState().setVisible(threadKey, questionId, false);
      };
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        useInlineQuestionVisibilityStore
          .getState()
          .setVisible(threadKey, questionId, Boolean(entry?.isIntersecting));
      },
      { threshold: 0.1 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      useInlineQuestionVisibilityStore.getState().setVisible(threadKey, questionId, false);
    };
  }, [agentId, isOpen, questionId, serverId]);

  const context = useMemo(
    () => (
      <View style={styles.badgeRow}>
        <ThemedQuestionIcon size={15} uniProps={accentIcon} />
        <Text style={styles.badgeText}>Open question</Text>
      </View>
    ),
    [],
  );

  if (!question || question.status === "withdrawn") return children ?? null;

  if (question.status === "answered" && !expandedAnswered && !highlighted) {
    return (
      <View ref={containerRef} style={styles.container} testID={`inline-question-${question.id}`}>
        <PressHighlight
          onPress={toggleAnswered}
          style={styles.answeredRow}
          accessibilityRole="button"
          accessibilityLabel={`Answered question: ${question.question}. Tap to expand.`}
        >
          <ThemedChevronRight size={16} uniProps={mutedIcon} />
          <View style={styles.answeredBody}>
            <Text style={styles.answeredQuestion} numberOfLines={1}>
              {question.question}
            </Text>
            <Text style={styles.answeredAnswer} numberOfLines={1}>
              {`Answered: ${question.answer ?? ""}${question.answeredAt ? ` · ${formatTimeAgo(new Date(question.answeredAt))}` : ""}`}
            </Text>
          </View>
        </PressHighlight>
      </View>
    );
  }

  return (
    <View
      ref={containerRef}
      style={[styles.container, highlighted && styles.containerHighlighted]}
      testID={`inline-question-${question.id}`}
    >
      {question.status === "answered" ? (
        <View style={styles.answeredExpanded}>
          <PressHighlight
            onPress={toggleAnswered}
            style={styles.answeredHeader}
            accessibilityRole="button"
            accessibilityLabel="Collapse answered question"
          >
            <ThemedChevronDown size={16} uniProps={mutedIcon} />
            <Text style={styles.answeredQuestion}>{question.question}</Text>
          </PressHighlight>
          <Text selectable={isNative || undefined} style={styles.answeredAnswerSelectable}>
            {"Answer: "}
            <LinkedText>{question.answer ?? ""}</LinkedText>
          </Text>
        </View>
      ) : (
        <OpenQuestion
          serverId={serverId}
          question={question}
          tasks={tasks}
          first
          canAnswer={canAnswer}
          pending={pendingId === question.id}
          onAnswer={answer}
          canDismiss={canDismiss}
          dismissing={dismissingId === question.id}
          onDismiss={dismissSupported && !readOnly ? dismiss : undefined}
          context={context}
          forgeContext={forgeContext}
          highlighted={highlighted}
          testIDPrefix="inline-open-question"
        />
      )}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  container: {
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    overflow: "hidden",
    marginVertical: theme.spacing[1.5],
  },
  containerHighlighted: {
    borderColor: theme.colors.accent,
  },
  badgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  badgeText: {
    color: theme.colors.accent,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  answeredRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    minHeight: 44,
  },
  answeredBody: { flex: 1, minWidth: 0, gap: 2 },
  answeredQuestion: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  answeredAnswer: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  answeredAnswerSelectable: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  answeredExpanded: {
    padding: theme.spacing[3],
    gap: theme.spacing[1.5],
  },
  answeredHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    minHeight: 32,
  },
}));
