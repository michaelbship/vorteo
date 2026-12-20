import { useCallback, useMemo } from "react";
import { useThreadRowsInOrder } from "./thread-order";
import { Text, View, type GestureResponderEvent } from "react-native";
import { useTranslation } from "react-i18next";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronDown, ChevronRight, MessageCircleQuestion } from "lucide-react-native";
import { StatusMark } from "@/components/status-mark";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { resolveAgentLabel } from "@/agent-presentation";
import { usePendingArchiveAgentIds } from "@/hooks/use-archive-agent";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { useSessionStore } from "@/stores/session-store";
import { useSidebarThreadFoldStore } from "@/stores/sidebar-thread-fold-store";
import type { Theme } from "@/styles/theme";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { agentStateWord } from "@/utils/sidebar-agent-state";
import {
  buildWorkspaceThreadRows,
  sameWorkspaceThreadRows,
  type WorkspaceThreadRow,
} from "@/utils/workspace-agent-activity";
import { useVortonTouch } from "@/vorton-touch";
import { useLayoutSetting } from "@/layout-settings/use-layout-setting";
import { FadingSingleLineText } from "@/components/ui/fading-single-line-text";
import { SidebarDisclosureBody } from "./disclosure-body";
import { sidebarIndentStyle } from "./indent";
import {
  ThreadOutlineRow,
  threadOutlineLineStyles,
  threadWantsYou,
  useOpenThread,
  type OpenThread,
} from "./thread-outline";

/** A workspace folds its threads out only when it has more than one; one thread is its own row. */
export const MIN_FOLDABLE_THREADS = 2;

const NO_ROWS: readonly WorkspaceThreadRow[] = [];

/**
 * A workspace's own threads, each in its own state, most urgent first. The rows are shared by
 * every workspace on the host and rebuilt when any agent changes; this keeps the previous list
 * while it shows the same thing, so a title edit re-renders its own workspace's lines only.
 */
export function useWorkspaceThreadRows(
  serverId: string,
  workspaceId: string,
): readonly WorkspaceThreadRow[] {
  const pending = usePendingArchiveAgentIds(serverId);
  return useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      const agents = state.sessions[serverId]?.agents;
      return agents ? buildWorkspaceThreadRows(agents, workspaceId, pending) : NO_ROWS;
    },
    sameWorkspaceThreadRows,
  );
}

/**
 * How many threads the workspace would fold out. The count on a row and in its hover card
 * subscribe to this number, not to the rows, so a thread changing title or state leaves them
 * alone.
 */
export function useWorkspaceThreadCount(serverId: string, workspaceId: string): number {
  const pending = usePendingArchiveAgentIds(serverId);
  return useSessionStore((state) => {
    const agents = state.sessions[serverId]?.agents;
    return agents ? buildWorkspaceThreadRows(agents, workspaceId, pending).length : 0;
  });
}

const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedQuestion = withUnistyles(MessageCircleQuestion);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const warningColor = (theme: Theme) => ({ color: theme.colors.statusWarning });

/**
 * The thread count with a caret on a workspace row ("3 ⌄"). Pressing it folds the threads out
 * under the row or back in. Absent for a workspace with one thread.
 */
export function WorkspaceThreadFoldToggle({ workspace }: { workspace: SidebarWorkspaceEntry }) {
  const { t } = useTranslation();
  const count = useWorkspaceThreadCount(workspace.serverId, workspace.workspaceId);
  const open = useSidebarThreadFoldStore((state) =>
    state.openWorkspaceKeys.has(workspace.workspaceKey),
  );
  const toggle = useSidebarThreadFoldStore((state) => state.toggleWorkspaceThreads);
  const touch = useVortonTouch();
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      toggle(workspace.workspaceKey);
    },
    [toggle, workspace.workspaceKey],
  );
  const handlePressIn = useCallback((event: GestureResponderEvent) => event.stopPropagation(), []);
  const accessibilityState = useMemo(() => ({ expanded: open }), [open]);
  if (count < MIN_FOLDABLE_THREADS) return null;
  const label = open ? t("sidebar.threads.hide") : t("sidebar.threads.show", { count });
  const Caret = open ? ThemedChevronDown : ThemedChevronRight;
  return (
    <Tooltip enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={accessibilityState}
          onPressIn={handlePressIn}
          onPress={handlePress}
          style={[styles.toggle, touch && styles.toggleTouch]}
          highlightStyle={styles.togglePressed}
          testID={`sidebar-workspace-threads-toggle-${workspace.workspaceKey}`}
        >
          <Text style={styles.toggleCount}>{count}</Text>
          <Caret size={12} uniProps={mutedColor} />
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent>
        <TooltipText label={label} />
      </TooltipContent>
    </Tooltip>
  );
}

/** The threads folded out under a workspace row, one line each. */
export function WorkspaceThreadLines({
  workspace,
  indentLevel = 0,
  onBeforeNavigate,
}: {
  workspace: SidebarWorkspaceEntry;
  /** The workspace row's level; thread lines sit one level in. */
  indentLevel?: number;
  /**
   * The workspace row's own pre-navigation callback. On a phone it shows the conversation instead
   * of the sidebar, and the rail flyout closes with it, so a thread line must call it too.
   */
  onBeforeNavigate?: () => void;
}) {
  const threadRows = useWorkspaceThreadRows(workspace.serverId, workspace.workspaceId);
  const rows = useThreadRowsInOrder(workspace.serverId, threadRows);
  const open = useSidebarThreadFoldStore((state) =>
    state.openWorkspaceKeys.has(workspace.workspaceKey),
  );
  // Thread rows as marks: each line sits on a tree line, lit for the thread on screen, with its
  // state as a mark alone and its helpers as an outline below.
  const glyphs = useLayoutSetting("sidebarRows") === "mark";
  if (rows.length < MIN_FOLDABLE_THREADS) return null;
  const Lines = glyphs ? OutlinedThreadLines : StockThreadLines;
  return (
    <SidebarDisclosureBody expanded={open}>
      <View testID={`sidebar-workspace-threads-${workspace.workspaceKey}`}>
        <Lines
          workspace={workspace}
          rows={rows}
          indentLevel={indentLevel + 1}
          onBeforeNavigate={onBeforeNavigate}
        />
      </View>
    </SidebarDisclosureBody>
  );
}

interface ThreadLinesProps {
  workspace: SidebarWorkspaceEntry;
  rows: readonly WorkspaceThreadRow[];
  indentLevel: number;
  onBeforeNavigate?: () => void;
}

/** The stock lines. They mark no thread as open, so they read nothing about the open thread. */
function StockThreadLines({ workspace, rows, indentLevel, onBeforeNavigate }: ThreadLinesProps) {
  return rows.map((row) => (
    <WorkspaceThreadLine
      key={row.agentId}
      serverId={workspace.serverId}
      workspaceId={workspace.workspaceId}
      row={row}
      indentLevel={indentLevel}
      outline={null}
      onBeforeNavigate={onBeforeNavigate}
    />
  ));
}

/** The lines as an outline; only these follow which thread is on screen. */
function OutlinedThreadLines({ workspace, rows, indentLevel, onBeforeNavigate }: ThreadLinesProps) {
  const openThread = useOpenThread(workspace);
  return rows.map((row) => (
    <WorkspaceThreadLine
      key={row.agentId}
      serverId={workspace.serverId}
      workspaceId={workspace.workspaceId}
      row={row}
      indentLevel={indentLevel}
      outline={openThread}
      onBeforeNavigate={onBeforeNavigate}
    />
  ));
}

/**
 * One thread line. With `outline` (sidebar rows as glyphs) the same line is drawn inside an
 * outline row: the tree line beside it carries the indent and lights for the open thread, and the
 * state word leaves the line for the hover text and the accessibility label.
 */
function WorkspaceThreadLine({
  serverId,
  workspaceId,
  row,
  indentLevel,
  outline,
  onBeforeNavigate,
}: {
  serverId: string;
  workspaceId: string;
  row: WorkspaceThreadRow;
  indentLevel: number;
  /** The open thread, when lines are drawn as an outline; null for the stock line. */
  outline: OpenThread | null;
  onBeforeNavigate?: () => void;
}) {
  if (!outline) {
    return (
      <ThreadLine
        serverId={serverId}
        row={row}
        indentLevel={indentLevel}
        lit={null}
        onBeforeNavigate={onBeforeNavigate}
      />
    );
  }
  return (
    <ThreadOutlineRow
      serverId={serverId}
      workspaceId={workspaceId}
      agentId={row.agentId}
      indentLevel={indentLevel}
      open={outline}
      onBeforeNavigate={onBeforeNavigate}
    >
      {({ lit }) => (
        <ThreadLine
          serverId={serverId}
          row={row}
          indentLevel={indentLevel}
          lit={lit}
          onBeforeNavigate={onBeforeNavigate}
        />
      )}
    </ThreadOutlineRow>
  );
}

const SELECTED_LINE = { selected: true } as const;

/** The stock line's styles, or the outline's when `lit` says the line is part of one. */
function threadLineStyles(lit: boolean | null, wantsYou: boolean, touch: boolean, indent: number) {
  if (lit === null) {
    return {
      line: [styles.line, touch && styles.lineTouch, sidebarIndentStyle(indent)],
      title: [styles.title, wantsYou && styles.titleLit],
    };
  }
  return {
    line: [
      styles.line,
      touch && styles.lineTouch,
      threadOutlineLineStyles.line,
      lit && threadOutlineLineStyles.lineLit,
    ],
    title: [styles.title, wantsYou && styles.titleLit, lit && threadOutlineLineStyles.titleOpen],
  };
}

function ThreadLine({
  serverId,
  row,
  indentLevel,
  lit,
  onBeforeNavigate,
}: {
  serverId: string;
  row: WorkspaceThreadRow;
  indentLevel: number;
  /** null: the stock line. Otherwise the line is part of an outline, lit when its thread is open. */
  lit: boolean | null;
  onBeforeNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const touch = useVortonTouch();
  const word = agentStateWord(row.state, t);
  const title = resolveAgentLabel(row.title) ?? t("sidebar.threads.untitled");
  const wantsYou = threadWantsYou(row.state);
  const outlined = lit !== null;
  const lineStyles = threadLineStyles(lit, wantsYou, touch, indentLevel);
  const migratedBadge = t("sidebar.threads.migratedFromDevBadge");
  const migratedTooltip = t("sidebar.threads.migratedFromDevTooltip");
  const a11yLabel = row.migratedFromDev
    ? `${title}, ${migratedTooltip}, ${word}`
    : `${title}, ${word}`;
  const tipParts: string[] = [];
  if (row.migratedFromDev) tipParts.push(migratedTooltip);
  if (row.openQuestions > 0) {
    tipParts.push(t("sidebar.threads.openQuestions", { count: row.openQuestions }));
  }
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    navigateToAgent({ serverId, agentId: row.agentId });
  }, [onBeforeNavigate, row.agentId, serverId]);
  return (
    <Tooltip enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={a11yLabel}
          accessibilityState={lit ? SELECTED_LINE : undefined}
          onPress={handlePress}
          style={lineStyles.line}
          highlightStyle={styles.linePressed}
          testID={`sidebar-workspace-thread-${row.agentId}`}
        >
          <View style={styles.markSlot}>
            <StatusMark
              state={row.state}
              surface={lit ? "surfaceSidebarSelected" : "surfaceSidebar"}
              tone={wantsYou || lit ? "lit" : "calm"}
              testID={`sidebar-workspace-thread-mark-${row.state}`}
            />
          </View>
          {outlined ? (
            <FadingSingleLineText
              containerStyle={styles.titleClip}
              style={lineStyles.title}
              testID={`sidebar-workspace-thread-title-${row.agentId}`}
            >
              {title}
            </FadingSingleLineText>
          ) : (
            <Text style={lineStyles.title} numberOfLines={1}>
              {title}
            </Text>
          )}
          {row.migratedFromDev ? (
            <View
              style={styles.migratedBadge}
              testID={`sidebar-workspace-thread-migrated-${row.agentId}`}
            >
              <Text style={styles.migratedText}>{migratedBadge}</Text>
            </View>
          ) : null}
          {row.openQuestions > 0 ? (
            <View style={styles.questionBadge}>
              <ThemedQuestion size={12} uniProps={warningColor} />
              <Text style={styles.questionText}>{row.openQuestions}</Text>
            </View>
          ) : null}
          {outlined ? null : (
            <Text style={styles.word} numberOfLines={1}>
              {word}
            </Text>
          )}
        </PressHighlight>
      </TooltipTrigger>
      {/* Explains the line's mark with the same mark, as every sidebar icon is explained. */}
      <TooltipContent>
        <View style={styles.tip}>
          <StatusMark state={row.state} surface="popover" />
          <TooltipText
            label={word}
            description={tipParts.length > 0 ? tipParts.join(" · ") : undefined}
          />
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  toggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 1,
    paddingHorizontal: theme.spacing[1],
    minHeight: 20,
    borderRadius: theme.borderRadius.md,
  },
  toggleTouch: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
  },
  togglePressed: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  toggleCount: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 28,
    paddingRight: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  lineTouch: {
    minHeight: 44,
  },
  linePressed: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  markSlot: {
    width: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  titleLit: {
    color: theme.colors.foreground,
  },
  titleClip: {
    flex: 1,
    minWidth: 0,
  },
  questionBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.statusWarningTint,
  },
  questionText: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
  },
  migratedBadge: {
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  migratedText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.code,
  },
  word: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
  },
  tip: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));
