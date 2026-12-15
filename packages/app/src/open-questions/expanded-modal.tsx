import {
  questionOptions,
  type AgentQuestion,
  type QuestionInput,
} from "@getpaseo/protocol/agent-questions";
import { Clock, Image as ImageIcon, ListTodo } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View, type LayoutChangeEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { AdaptiveModalSheet, FULL_SHEET_SNAP_POINTS } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ScrollView } from "@/components/ui/scroll-view";
import { useIsCompactFormFactor } from "@/constants/layout";
import { SidebarSurfaceContext } from "@/styles/surface-backdrop";
import type { Theme } from "@/styles/theme";
import type { TodoEntry } from "@/types/stream";
import {
  AnsweredQuestions,
  OpenQuestion,
  useQuestionAnswer,
  useQuestionDismiss,
  type AnswerInput,
} from "./card";
import { QuestionForgeSummaryBadge } from "./forge-links";
import { extractQuestionForgeLinks, type QuestionForgeContext } from "./forge-references";
import { collectQuestionGallerySlides } from "./media-gallery";

const MODAL_ICON = <TaskCardIcon kind="question" />;
const ThemedImageIcon = withUnistyles(ImageIcon);
const ThemedClockIcon = withUnistyles(Clock);
const ThemedTodoIcon = withUnistyles(ListTodo);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const accentIcon = (theme: Theme) => ({ color: theme.colors.accent });

export interface ExpandedQuestionEntry {
  key: string;
  serverId: string;
  agentId: string;
  question: AgentQuestion;
  tasks: readonly TodoEntry[];
  readOnly: boolean;
  /** Optional GitHub/forge context for direct PR/issue links and badges. */
  forgeContext?: QuestionForgeContext | null;
  /** Optional shared answer controller (used in single-thread mode). */
  answerState?: {
    canAnswer: boolean;
    pending: boolean;
    onAnswer: (input: AnswerInput) => void;
  };
  /** Optional shared delete controller (used in single-thread mode). */
  dismissState?: {
    supported: boolean;
    canDismiss: boolean;
    pending: boolean;
    onDismiss: (questionId: string) => Promise<unknown>;
  };
  onShowTasks?: () => void;
  /** Rendered above the question body inside the decision card (e.g. thread origin + Open). */
  context?: ReactNode;
  /** Extra text matched by the header search filter (e.g. thread title / project label). */
  searchContext?: string;
  /** Secondary line shown under the question title in the desktop outline rail. */
  railSubtitle?: string;
}

type FilterBucket = "all" | "media" | "choice" | "multi" | "confirm" | "text" | "timed";

function questionKind(input: QuestionInput | undefined): "choice" | "multi" | "confirm" | "text" {
  return input?.kind ?? "text";
}

function kindShortLabel(kind: "choice" | "multi" | "confirm" | "text"): string {
  switch (kind) {
    case "choice":
      return "Choice";
    case "multi":
      return "Multi-select";
    case "confirm":
      return "Confirm";
    case "text":
      return "Text";
  }
}

function questionMediaCount(question: AgentQuestion): number {
  return collectQuestionGallerySlides(question).length;
}

function matchesSearch(entry: ExpandedQuestionEntry, needle: string): boolean {
  if (!needle) return true;
  const q = entry.question;
  if (
    q.question.toLowerCase().includes(needle) ||
    q.why.toLowerCase().includes(needle) ||
    q.recommendedDefault.toLowerCase().includes(needle)
  ) {
    return true;
  }
  if (entry.searchContext && entry.searchContext.toLowerCase().includes(needle)) {
    return true;
  }
  for (const option of questionOptions(q.input)) {
    if (
      option.label.toLowerCase().includes(needle) ||
      (option.description && option.description.toLowerCase().includes(needle))
    ) {
      return true;
    }
  }
  return false;
}

function matchesBucket(question: AgentQuestion, bucket: FilterBucket): boolean {
  if (bucket === "all") return true;
  if (bucket === "media") return questionMediaCount(question) > 0;
  if (bucket === "timed") return Boolean(question.defaultAppliesAfter);
  return questionKind(question.input) === bucket;
}

function computeBucketCounts(entries: readonly ExpandedQuestionEntry[]) {
  const counts: Record<FilterBucket, number> = {
    all: entries.length,
    media: 0,
    choice: 0,
    multi: 0,
    confirm: 0,
    text: 0,
    timed: 0,
  };
  for (const entry of entries) {
    const q = entry.question;
    counts[questionKind(q.input)] += 1;
    if (questionMediaCount(q) > 0) counts.media += 1;
    if (q.defaultAppliesAfter) counts.timed += 1;
  }
  return counts;
}

const BUCKET_DEFS: ReadonlyArray<{ id: FilterBucket; label: string }> = [
  { id: "all", label: "All" },
  { id: "media", label: "With media" },
  { id: "choice", label: "Choice" },
  { id: "multi", label: "Multi" },
  { id: "confirm", label: "Confirm" },
  { id: "text", label: "Text" },
  { id: "timed", label: "Timed" },
];

function FilterPill({
  id,
  label,
  count,
  active,
  onSelect,
}: {
  id: FilterBucket;
  label: string;
  count: number;
  active: boolean;
  onSelect: (bucket: FilterBucket) => void;
}) {
  const press = useCallback(() => onSelect(id), [id, onSelect]);
  const accessibilityState = useMemo(() => ({ selected: active }), [active]);
  return (
    <PressHighlight
      onPress={press}
      style={[styles.filterPill, active && styles.filterPillActive]}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      testID={`open-questions-modal-filter-${id}`}
    >
      <Text style={[styles.filterPillText, active && styles.filterPillTextActive]}>
        {`${label} (${count})`}
      </Text>
    </PressHighlight>
  );
}

function RailItem({
  entry,
  index,
  active,
  onJump,
}: {
  entry: ExpandedQuestionEntry;
  index: number;
  active: boolean;
  onJump: (key: string) => void;
}) {
  const kind = questionKind(entry.question.input);
  const mediaCount = useMemo(() => questionMediaCount(entry.question), [entry.question]);
  const forgeLinks = useMemo(
    () => extractQuestionForgeLinks(entry.question, entry.forgeContext),
    [entry.question, entry.forgeContext],
  );
  const hasTimer = Boolean(entry.question.defaultAppliesAfter);
  const blockCount = entry.question.blocks?.length ?? 0;
  const press = useCallback(() => onJump(entry.key), [entry.key, onJump]);
  const accessibilityState = useMemo(() => ({ selected: active }), [active]);
  return (
    <PressHighlight
      onPress={press}
      style={[styles.railItem, active && styles.railItemActive]}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      accessibilityLabel={`Jump to question ${index + 1}: ${entry.question.question}`}
      testID={`open-questions-modal-rail-${entry.question.id}`}
    >
      <View style={styles.railItemTop}>
        <View style={[styles.indexBadge, active && styles.indexBadgeActive]}>
          <Text style={[styles.indexBadgeText, active && styles.indexBadgeTextActive]}>
            {String(index + 1)}
          </Text>
        </View>
        <Text style={[styles.railTitle, active && styles.railTitleActive]} numberOfLines={2}>
          {entry.question.question}
        </Text>
      </View>
      <View style={styles.railMeta}>
        <View style={styles.kindTag}>
          <Text style={styles.kindTagText}>{kindShortLabel(kind)}</Text>
        </View>
        <QuestionForgeSummaryBadge links={forgeLinks} compact />
        {mediaCount > 0 ? (
          <View style={styles.metaChip}>
            <ThemedImageIcon size={12} uniProps={accentIcon} />
            <Text style={styles.metaChipText}>{String(mediaCount)}</Text>
          </View>
        ) : null}
        {hasTimer ? (
          <View style={styles.metaChip}>
            <ThemedClockIcon size={12} uniProps={mutedIcon} />
          </View>
        ) : null}
        {blockCount > 0 ? (
          <View style={styles.metaChip}>
            <ThemedTodoIcon size={12} uniProps={mutedIcon} />
            <Text style={styles.metaChipText}>{String(blockCount)}</Text>
          </View>
        ) : null}
      </View>
      {entry.railSubtitle ? (
        <Text style={styles.railSubtitle} numberOfLines={1}>
          {entry.railSubtitle}
        </Text>
      ) : null}
    </PressHighlight>
  );
}

function ModalQuestionCard({
  entry,
  index,
  total,
  active,
  onLayoutCard,
}: {
  entry: ExpandedQuestionEntry;
  index: number;
  total: number;
  active: boolean;
  onLayoutCard: (key: string, y: number) => void;
}) {
  const localAnswer = useQuestionAnswer(entry.serverId, entry.agentId, entry.readOnly);
  const localDismiss = useQuestionDismiss(entry.serverId, entry.agentId, entry.readOnly);
  const canAnswer = entry.answerState ? entry.answerState.canAnswer : localAnswer.canAnswer;
  const pending = entry.answerState
    ? entry.answerState.pending
    : localAnswer.pendingId === entry.question.id;
  const onAnswer = entry.answerState ? entry.answerState.onAnswer : localAnswer.answer;
  const dismissSupported = entry.dismissState
    ? entry.dismissState.supported
    : localDismiss.supported;
  const canDismiss = entry.dismissState ? entry.dismissState.canDismiss : localDismiss.canDismiss;
  const dismissing = entry.dismissState
    ? entry.dismissState.pending
    : localDismiss.pendingId === entry.question.id;
  const onDismiss = entry.dismissState ? entry.dismissState.onDismiss : localDismiss.dismiss;
  const kind = questionKind(entry.question.input);
  const mediaCount = useMemo(() => questionMediaCount(entry.question), [entry.question]);
  const forgeLinks = useMemo(
    () => extractQuestionForgeLinks(entry.question, entry.forgeContext),
    [entry.question, entry.forgeContext],
  );
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      onLayoutCard(entry.key, event.nativeEvent.layout.y);
    },
    [entry.key, onLayoutCard],
  );
  return (
    <View
      onLayout={handleLayout}
      style={[styles.decisionCard, active && styles.decisionCardActive]}
      testID={`open-questions-modal-item-${entry.question.id}`}
    >
      <View style={styles.cardTopBar}>
        <View style={styles.cardTopLeft}>
          <View style={[styles.indexBadge, active && styles.indexBadgeActive]}>
            <Text style={[styles.indexBadgeText, active && styles.indexBadgeTextActive]}>
              {`${index + 1} / ${total}`}
            </Text>
          </View>
          <View style={styles.kindTag}>
            <Text style={styles.kindTagText}>{kindShortLabel(kind)}</Text>
          </View>
          <QuestionForgeSummaryBadge links={forgeLinks} />
          {mediaCount > 0 ? (
            <View style={styles.metaChip}>
              <ThemedImageIcon size={13} uniProps={accentIcon} />
              <Text style={styles.metaChipText}>
                {mediaCount === 1 ? "1 image" : `${mediaCount} images`}
              </Text>
            </View>
          ) : null}
        </View>
        {entry.question.defaultAppliesAfter ? (
          <View style={styles.metaChip}>
            <ThemedClockIcon size={13} uniProps={mutedIcon} />
            <Text style={styles.metaChipText}>Timed default</Text>
          </View>
        ) : null}
      </View>
      <SidebarSurfaceContext.Provider value={false}>
        <OpenQuestion
          serverId={entry.serverId}
          question={entry.question}
          tasks={entry.tasks}
          first
          canAnswer={canAnswer}
          pending={pending}
          onAnswer={onAnswer}
          canDismiss={canDismiss}
          dismissing={dismissing}
          onDismiss={dismissSupported && !entry.readOnly ? onDismiss : undefined}
          onShowTasks={entry.onShowTasks}
          context={entry.context}
          forgeContext={entry.forgeContext}
          highlighted={false}
          testIDPrefix="modal-open-question"
        />
      </SidebarSurfaceContext.Provider>
    </View>
  );
}

/**
 * Large floating focus modal for working through many or complex Open Questions without
 * sidebar crowding. Pairs a header search bar and capability filter pills with a desktop
 * jump-index rail and spacious decision cards.
 */
export function ExpandedOpenQuestionsModal({
  visible,
  onClose,
  title = "Open questions",
  entries,
  answered = EMPTY_ANSWERED,
  leadingContent,
  leadingCount = 0,
  initialFocusedKey,
  testID = "open-questions-modal",
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  entries: readonly ExpandedQuestionEntry[];
  answered?: readonly AgentQuestion[];
  /** Optional leading items rendered above questions (e.g. pending approvals in global mode). */
  leadingContent?: ReactNode;
  leadingCount?: number;
  initialFocusedKey?: string | null;
  testID?: string;
}) {
  const compact = useIsCompactFormFactor();
  const [filterText, setFilterText] = useState("");
  const [filterResetKey, setFilterResetKey] = useState(0);
  const [bucket, setBucket] = useState<FilterBucket>("all");
  const [activeKey, setActiveKey] = useState<string | null>(initialFocusedKey ?? null);
  const [showAnswered, setShowAnswered] = useState(false);
  const mainScrollRef = useRef<ScrollView>(null);
  const cardOffsetsRef = useRef<Map<string, number>>(new Map());

  // The requested card is scrolled to once it has been laid out, which can be after the modal
  // opens: a notification tap can arrive before the questions have loaded.
  const pendingScrollKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (visible && initialFocusedKey) {
      setActiveKey(initialFocusedKey);
      pendingScrollKeyRef.current = initialFocusedKey;
    }
  }, [initialFocusedKey, visible]);

  const bucketCounts = useMemo(() => computeBucketCounts(entries), [entries]);
  const needle = filterText.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      entries.filter(
        (entry) => matchesBucket(entry.question, bucket) && matchesSearch(entry, needle),
      ),
    [bucket, entries, needle],
  );

  const visibleBuckets = useMemo(
    () => BUCKET_DEFS.filter((item) => item.id === "all" || bucketCounts[item.id] > 0),
    [bucketCounts],
  );

  useEffect(() => {
    if (bucket !== "all" && bucketCounts[bucket] === 0) {
      setBucket("all");
    }
  }, [bucket, bucketCounts]);

  const resetFilters = useCallback(() => {
    setBucket("all");
    setFilterText("");
    setFilterResetKey((n) => n + 1);
  }, []);

  const toggleAnswered = useCallback(() => setShowAnswered((v) => !v), []);

  const handleCardLayout = useCallback((key: string, y: number) => {
    cardOffsetsRef.current.set(key, y);
    if (pendingScrollKeyRef.current !== key) return;
    pendingScrollKeyRef.current = null;
    mainScrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
  }, []);

  const jumpToEntry = useCallback((key: string) => {
    setActiveKey(key);
    const y = cardOffsetsRef.current.get(key);
    if (y !== undefined) {
      mainScrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
    }
  }, []);

  const subtitleText = useMemo(() => {
    const parts: string[] = [];
    const totalWaiting = entries.length + leadingCount;
    parts.push(`${totalWaiting} waiting`);
    if (bucketCounts.media > 0) parts.push(`${bucketCounts.media} with previews`);
    if (bucketCounts.timed > 0) parts.push(`${bucketCounts.timed} timed`);
    if (answered.length > 0) parts.push(`${answered.length} answered`);
    return parts.join(" · ");
  }, [answered.length, bucketCounts.media, bucketCounts.timed, entries.length, leadingCount]);

  const header = useMemo(
    () => ({
      leading: MODAL_ICON,
      title,
      subtitle: <Text style={styles.headerSubtitle}>{subtitleText}</Text>,
      search: {
        placeholder: "Filter questions, descriptions, or options...",
        onChange: setFilterText,
        resetKey: filterResetKey,
        testID: `${testID}-search`,
      },
    }),
    [filterResetKey, subtitleText, testID, title],
  );

  const showRail = !compact && filtered.length > 1;
  const resolvedActiveKey =
    activeKey && filtered.some((item) => item.key === activeKey)
      ? activeKey
      : (filtered[0]?.key ?? null);

  return (
    <AdaptiveModalSheet
      visible={visible}
      onClose={onClose}
      header={header}
      snapPoints={FULL_SHEET_SNAP_POINTS}
      desktopMaxWidth={1240}
      desktopHeight="92%"
      scrollable={false}
      contentStyle={styles.sheetContentFlush}
      testID={testID}
    >
      <View style={styles.root}>
        {visibleBuckets.length > 1 ? (
          <View style={styles.filterStrip}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterStripContent}
            >
              {visibleBuckets.map((item) => (
                <FilterPill
                  key={item.id}
                  id={item.id}
                  label={item.label}
                  count={bucketCounts[item.id]}
                  active={bucket === item.id}
                  onSelect={setBucket}
                />
              ))}
            </ScrollView>
          </View>
        ) : null}

        <View style={styles.workspace}>
          {showRail ? (
            <View style={styles.rail}>
              <ScrollView
                style={styles.paneScroll}
                contentContainerStyle={styles.railContent}
                testID={`${testID}-rail`}
              >
                {filtered.map((entry, idx) => (
                  <RailItem
                    key={entry.key}
                    entry={entry}
                    index={idx}
                    active={entry.key === resolvedActiveKey}
                    onJump={jumpToEntry}
                  />
                ))}
              </ScrollView>
            </View>
          ) : null}

          <ScrollView
            ref={mainScrollRef}
            style={styles.paneScroll}
            contentContainerStyle={styles.mainContent}
            keyboardShouldPersistTaps="handled"
            testID={`${testID}-list`}
          >
            <View style={styles.mainInner}>
              {leadingContent}

              {filtered.map((entry, idx) => (
                <ModalQuestionCard
                  key={entry.key}
                  entry={entry}
                  index={idx}
                  total={filtered.length}
                  active={entry.key === resolvedActiveKey && showRail}
                  onLayoutCard={handleCardLayout}
                />
              ))}

              {filtered.length === 0 && leadingCount === 0 ? (
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyTitle}>
                    {entries.length === 0
                      ? "All caught up — no open questions waiting."
                      : "No open questions match your current filter."}
                  </Text>
                  {entries.length > 0 ? (
                    <Button variant="outline" size="md" onPress={resetFilters}>
                      Reset filters
                    </Button>
                  ) : null}
                </View>
              ) : null}

              {answered.length > 0 ? (
                <View style={styles.answeredSection}>
                  <AnsweredQuestions
                    answered={answered}
                    visible={showAnswered}
                    onToggle={toggleAnswered}
                  />
                </View>
              ) : null}
            </View>
          </ScrollView>
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

const EMPTY_ANSWERED: readonly AgentQuestion[] = [];

const styles = StyleSheet.create((theme) => ({
  sheetContentFlush: {
    padding: 0,
    gap: 0,
    flex: 1,
    minHeight: 0,
  },
  root: {
    flex: 1,
    minHeight: 0,
  },
  headerSubtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  filterStrip: {
    flexShrink: 0,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.divider,
    backgroundColor: theme.colors.surface0,
  },
  filterStripContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[6],
    paddingVertical: theme.spacing[2],
  },
  filterPill: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  filterPillActive: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.accentSubtle,
  },
  filterPillText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  filterPillTextActive: {
    color: theme.colors.foreground,
  },
  workspace: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
  },
  rail: {
    width: 300,
    flexShrink: 0,
    borderRightWidth: 1,
    borderRightColor: theme.colors.divider,
    backgroundColor: theme.colors.surface0,
    minHeight: 0,
  },
  paneScroll: {
    flex: 1,
    minHeight: 0,
  },
  railContent: {
    padding: theme.spacing[3],
    gap: theme.spacing[1.5],
  },
  railItem: {
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: "transparent",
    gap: theme.spacing[1.5],
  },
  railItemActive: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
  },
  railItemTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  railTitle: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    lineHeight: 18,
  },
  railTitleActive: {
    color: theme.colors.foreground,
  },
  railMeta: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingLeft: 28,
  },
  railSubtitle: {
    paddingLeft: 28,
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
  },
  indexBadge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: theme.spacing[1.5],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  indexBadgeActive: {
    backgroundColor: theme.colors.accent,
  },
  indexBadgeText: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
    fontWeight: theme.fontWeight.semibold,
  },
  indexBadgeTextActive: {
    color: theme.colors.surface0,
  },
  kindTag: {
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  kindTagText: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
    fontWeight: theme.fontWeight.medium,
  },
  metaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  metaChipText: {
    color: theme.colors.foregroundMuted,
    fontSize: 11,
    fontWeight: theme.fontWeight.medium,
  },
  mainContent: {
    padding: theme.spacing[4],
    paddingBottom: theme.spacing[8],
    alignItems: "center",
  },
  mainInner: {
    width: "100%",
    maxWidth: 820,
    gap: theme.spacing[4],
  },
  decisionCard: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
  },
  decisionCardActive: {
    borderColor: theme.colors.accent,
  },
  cardTopBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[2],
    paddingBottom: theme.spacing[1],
  },
  cardTopLeft: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  emptyBox: {
    paddingVertical: theme.spacing[8],
    paddingHorizontal: theme.spacing[4],
    alignItems: "center",
    gap: theme.spacing[3],
  },
  emptyTitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  answeredSection: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.divider,
    paddingTop: theme.spacing[2],
  },
}));
