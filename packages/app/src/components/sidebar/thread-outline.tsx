import { Fragment, useCallback, type ReactNode } from "react";
import {
  Text,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useTranslation } from "react-i18next";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronDown, ChevronRight, MessageCircleQuestion } from "lucide-react-native";
import { resolveAgentLabel } from "@/agent-presentation";
import { StatusMark } from "@/components/status-mark";
import { FadingSingleLineText } from "@/components/ui/fading-single-line-text";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { usePendingArchiveAgentIds } from "@/hooks/use-archive-agent";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSidebarFocus } from "@/sidebar-focus/context";
import { useSessionStore } from "@/stores/session-store";
import { hoverStyle, hoverSurface, rowSurface } from "@/styles/hover";
import { useIsDockedChrome } from "@/appearance/shape";
import type { Theme } from "@/styles/theme";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { agentStateWord } from "@/utils/sidebar-agent-state";
import { useVortonTouch } from "@/vorton-touch";
import { SidebarDisclosureBody } from "./disclosure-body";
import { SIDEBAR_ROW_INSET, sidebarIndentStyle } from "./indent";
import {
  EMPTY_ROOT_SUBAGENT_SUMMARY,
  buildWorkspaceSubagentTree,
  sameRootSubagentSummary,
  resolveThreadLineOutline,
  threadWantsYou,
  useSidebarSubagentFoldStore,
  type OpenThread,
  type RootSubagentSummary,
  type SubagentTreeNode,
} from "./thread-outline-model";
import {
  useActiveThreadAncestorIds,
  useActiveWorkspaceThreadId,
} from "./use-active-workspace-thread";

const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedQuestion = withUnistyles(MessageCircleQuestion);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const warningColor = (theme: Theme) => ({ color: theme.colors.statusWarning });
const dangerColor = (theme: Theme) => ({ color: theme.colors.statusDanger });
const SELECTED = { selected: true } as const;
const NO_ANCESTORS: ReadonlySet<string> = new Set();

const NO_OPEN_THREAD: OpenThread = { agentId: null, ancestorIds: NO_ANCESTORS };

/**
 * Which of a workspace's threads is on screen. Only outlined thread lines call this; the stock
 * lines mark nothing as open and do not follow the route.
 */
export function useOpenThread(workspace: { serverId: string; workspaceId: string }): OpenThread {
  const selection = useActiveWorkspaceSelection();
  const selected =
    selection?.serverId === workspace.serverId && selection.workspaceId === workspace.workspaceId;
  const agentId = useActiveWorkspaceThreadId(workspace.serverId, workspace.workspaceId, selected);
  const ancestorIds = useActiveThreadAncestorIds(workspace.serverId, agentId);
  if (!selected) return NO_OPEN_THREAD;
  return { agentId, ancestorIds };
}

function useThreadHelpers(
  serverId: string,
  workspaceId: string,
  agentId: string,
  enabled: boolean,
): RootSubagentSummary {
  const pending = usePendingArchiveAgentIds(serverId);
  return useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      if (!enabled) return EMPTY_ROOT_SUBAGENT_SUMMARY;
      const agents = state.sessions[serverId]?.agents;
      return agents
        ? buildWorkspaceSubagentTree(agents, workspaceId, agentId, pending)
        : EMPTY_ROOT_SUBAGENT_SUMMARY;
    },
    sameRootSubagentSummary,
  );
}

/**
 * The tree line beside a thread line: a stem with a tick to the line. The open thread lights its
 * own part of that line, the stem above its tick and the tick, so nothing shifts and no second
 * mark is added.
 */
function ThreadRail({ agentId, lit }: { agentId: string; lit: boolean }) {
  return (
    <View style={styles.railColumn}>
      <View
        style={styles.railBranch}
        testID={lit ? `sidebar-selected-guide-${agentId}` : `sidebar-guide-${agentId}`}
      >
        <View style={[styles.railStem, lit && styles.railLit]} />
        <View style={[styles.railTick, lit && styles.railLit]} />
      </View>
      <View style={[styles.railStem, styles.railContinuation]} />
    </View>
  );
}

function HelperCountPill({
  agentId,
  summary,
  open,
  onToggle,
}: {
  agentId: string;
  summary: RootSubagentSummary;
  open: boolean;
  onToggle: (agentId: string, expanded: boolean) => void;
}) {
  const touch = useVortonTouch();
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      onToggle(agentId, !open);
    },
    [agentId, onToggle, open],
  );
  const handlePressIn = useCallback((event: GestureResponderEvent) => event.stopPropagation(), []);
  // Unfolded helpers show their own state; a folded family keeps the most urgent one on the pill.
  const urgency = open ? null : summary.highestUrgency;
  const danger = urgency === "failed";
  const warning = urgency === "needs_input" || urgency === "attention";
  let tint = mutedColor;
  if (danger) tint = dangerColor;
  else if (warning) tint = warningColor;
  const Caret = open ? ThemedChevronDown : ThemedChevronRight;
  const { t } = useTranslation();
  const label = t(
    open
      ? "settings.appearance.layoutSettings.sidebarRows.hideSubagents"
      : "settings.appearance.layoutSettings.sidebarRows.showSubagents",
    { count: summary.totalCount },
  );
  return (
    <Tooltip delayDuration={350} enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={label}
          aria-expanded={open}
          onPressIn={handlePressIn}
          onPress={handlePress}
          style={[
            styles.pill,
            !danger && !warning && styles.pillHover,
            warning && styles.pillWarning,
            danger && styles.pillDanger,
            touch && styles.pillTouch,
          ]}
          highlightStyle={styles.pressed}
          testID={`sidebar-thread-subagents-toggle-${agentId}`}
        >
          <Caret size={11} uniProps={tint} />
          <Text
            style={[
              styles.pillCount,
              warning && styles.pillCountWarning,
              danger && styles.pillCountDanger,
            ]}
          >
            {summary.totalCount}
          </Text>
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent side="right">
        <TooltipText label={label} />
      </TooltipContent>
    </Tooltip>
  );
}

interface HelperContext {
  serverId: string;
  openAgentId: string | null;
  onBeforeNavigate?: () => void;
}

/** Each helper owns its part of the guide; a helper's own helpers continue it one step in. */
function HelperOutline({
  nodes,
  parent,
  ...context
}: HelperContext & { nodes: readonly SubagentTreeNode[]; parent: SubagentTreeNode | null }) {
  return (
    <View style={[styles.outlineGroup, !parent && styles.outlineRoot]}>
      {nodes.map((node) => (
        <Fragment key={node.agentId}>
          <HelperLine {...context} node={node} parent={parent} />
          {node.children.length > 0 ? (
            <View testID={`sidebar-guide-continuation-${node.agentId}`} style={styles.outlineGuide}>
              <HelperOutline {...context} nodes={node.children} parent={node} />
            </View>
          ) : null}
        </Fragment>
      ))}
    </View>
  );
}

/** One helper: its state as a mark, its title, and the full status on hover and to a reader. */
function HelperLine({
  serverId,
  openAgentId,
  onBeforeNavigate,
  node,
  parent,
}: HelperContext & { node: SubagentTreeNode; parent: SubagentTreeNode | null }) {
  const { t } = useTranslation();
  const touch = useVortonTouch();
  const lit = openAgentId === node.agentId;
  const wantsYou = threadWantsYou(node.state);
  const word = agentStateWord(node.state, t);
  const title = resolveAgentLabel(node.title) ?? t("sidebar.threads.untitled");
  const parentTitle = parent
    ? (resolveAgentLabel(parent.title) ?? t("sidebar.threads.untitled"))
    : null;
  const details = [word];
  if (parentTitle) details.push(`${t("subagents.parent.parentAgent")} · ${parentTitle}`);
  if (node.openQuestions > 0) {
    details.push(t("sidebar.threads.openQuestions", { count: node.openQuestions }));
  }
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    navigateToAgent({ serverId, agentId: node.agentId });
  }, [node.agentId, onBeforeNavigate, serverId]);
  return (
    <View
      testID={lit ? `sidebar-selected-guide-${node.agentId}` : `sidebar-guide-${node.agentId}`}
      style={[styles.helperRow, styles.outlineGuide, lit && styles.outlineGuideLit]}
    >
      <Tooltip delayDuration={350} enabledOnMobile={false}>
        <TooltipTrigger asChild>
          <PressHighlight
            accessibilityRole="button"
            accessibilityLabel={[title, ...details].join(", ")}
            accessibilityState={lit ? SELECTED : undefined}
            onPress={handlePress}
            style={[
              styles.helperLine,
              !lit && styles.helperLineHover,
              lit && styles.lineLit,
              touch && styles.lineTouch,
            ]}
            highlightStyle={styles.pressed}
            testID={`sidebar-subagent-row-${node.agentId}`}
          >
            <View style={styles.markSlot}>
              <StatusMark
                state={node.state}
                surface={lit ? "surfaceSidebarSelected" : "surfaceSidebar"}
                tone={lit || wantsYou ? "lit" : "calm"}
                testID={`sidebar-subagent-mark-${node.state}`}
              />
            </View>
            <FadingSingleLineText
              containerStyle={styles.titleClip}
              style={[styles.helperTitle, wantsYou && styles.titleLit, lit && styles.titleOpen]}
              testID={`sidebar-subagent-title-${node.agentId}`}
            >
              {title}
            </FadingSingleLineText>
            {node.openQuestions > 0 ? (
              <View style={styles.questionBadge}>
                <ThemedQuestion size={12} uniProps={warningColor} />
                <Text style={styles.questionText}>{node.openQuestions}</Text>
              </View>
            ) : null}
          </PressHighlight>
        </TooltipTrigger>
        <TooltipContent side="right">
          <View style={styles.tip}>
            <StatusMark state={node.state} surface="popover" />
            <TooltipText label={title} description={details.join(" · ")} />
          </View>
        </TooltipContent>
      </Tooltip>
    </View>
  );
}

/** In a docked frame the thread line draws its own fill; elsewhere the whole row draws it. */
function outlineRowSurface(input: { docked: boolean; lit: boolean; trailing: boolean }) {
  if (input.docked) return [styles.railWrapperDocked, input.trailing && styles.railWrapperFlush];
  return [input.lit ? styles.rowSelected : styles.rowHoverable];
}

/**
 * A thread line drawn as part of an outline: the tree line beside it, lit for the open thread, a
 * count that unfolds the thread's helpers, and the helpers as an outline below. The line itself is
 * the stock thread line, passed as `children`, so whatever a thread line offers it offers here.
 * Controls that sit beside the line go in `trailing`, after the count and flush with the edge.
 */
export function ThreadOutlineRow({
  serverId,
  workspaceId,
  agentId,
  indentLevel,
  open,
  rail = true,
  trailing,
  overlay,
  rowTestID,
  rowStyle,
  onBeforeNavigate,
  children,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  indentLevel: number;
  open: OpenThread;
  /** False for a thread with nothing above it to hang from: no tree line is drawn. */
  rail?: boolean;
  trailing?: ReactNode;
  /** Hover-revealed trailing overlay (e.g. gradient scrim + ⋮ menu) anchored to the row's right edge. */
  overlay?: ReactNode;
  rowTestID?: string;
  rowStyle?: StyleProp<ViewStyle>;
  onBeforeNavigate?: () => void;
  children: (line: { lit: boolean }) => ReactNode;
}) {
  // Helper outlines open only while the sidebar is focused on one project, as the room for them.
  const outlines = Boolean(useSidebarFocus()?.focus);
  const docked = useIsDockedChrome();
  const helpers = useThreadHelpers(serverId, workspaceId, agentId, outlines);
  const unfolded = useSidebarSubagentFoldStore(
    (state) => state.overridesByParent.get(agentId) ?? null,
  );
  const setExpanded = useSidebarSubagentFoldStore((state) => state.setParentExpanded);
  const { lit, pill, expanded } = resolveThreadLineOutline({
    agentId,
    open,
    outlines,
    unfolded,
    helperCount: helpers.totalCount,
  });
  return (
    <View>
      <View
        testID={rowTestID}
        style={[
          styles.railWrapper,
          rowStyle,
          ...outlineRowSurface({ docked, lit, trailing: trailing !== undefined }),
          rail && sidebarIndentStyle(indentLevel),
        ]}
      >
        {rail ? <ThreadRail agentId={agentId} lit={lit} /> : null}
        <View style={styles.lineWithPill}>
          {children({ lit })}
          {pill ? (
            <HelperCountPill
              agentId={agentId}
              summary={helpers}
              open={expanded}
              onToggle={setExpanded}
            />
          ) : null}
          {trailing}
        </View>
        {overlay}
      </View>
      {pill ? (
        <SidebarDisclosureBody expanded={expanded}>
          <View
            testID={`sidebar-thread-subagents-${agentId}`}
            style={[sidebarIndentStyle(indentLevel + 1), styles.outlineInset]}
          >
            <HelperOutline
              serverId={serverId}
              nodes={helpers.children}
              parent={null}
              openAgentId={open.agentId}
              onBeforeNavigate={onBeforeNavigate}
            />
          </View>
        </SidebarDisclosureBody>
      ) : null}
    </View>
  );
}

/** A docked frame draws its tree lines as quiet borders; elsewhere they match the neutral icons. */
function treeLineColor(theme: Theme) {
  return theme.docked ? theme.colors.border : theme.colors.foregroundExtraMuted;
}

/** Styles the stock thread line takes when it is drawn inside an outline row. */
export const threadOutlineLineStyles = StyleSheet.create((theme) => ({
  line: {
    flex: 1,
    minWidth: 0,
    paddingLeft: SIDEBAR_ROW_INSET,
    paddingRight: 0,
  },
  // A transparent border at rest, so the docked lit line's border moves nothing.
  lineDocked: {
    borderWidth: theme.borderWidth[1],
    borderColor: "transparent",
    paddingRight: theme.spacing[2],
  },
  lineLit: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
  },
  lineLitDocked: { borderColor: theme.colors.border },
  titleOpen: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
  },
}));

const styles = StyleSheet.create((theme) => ({
  railWrapper: {
    position: "relative",
    flexDirection: "row",
    alignItems: "stretch",
    paddingRight: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
    userSelect: "none",
  },
  railWrapperDocked: { borderRadius: 0, overflow: "visible" },
  railWrapperFlush: { paddingRight: 0 },
  rowHoverable: hoverSurface(theme.colors.surfaceSidebar, theme.colors.surfaceSidebarHover),
  rowSelected: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
    ...rowSurface(theme.colors.surfaceSidebarSelected),
  },
  railColumn: {
    position: "relative",
    width: 10,
    alignSelf: "stretch",
    flexShrink: 0,
  },
  railBranch: { position: "absolute", left: 0, right: 0, top: 0, bottom: "50%" },
  railContinuation: { top: "50%" },
  railStem: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: 1.5,
    backgroundColor: treeLineColor(theme),
  },
  railTick: {
    position: "absolute",
    left: 1.5,
    top: "100%",
    width: 7,
    height: 1,
    backgroundColor: treeLineColor(theme),
  },
  railLit: { backgroundColor: theme.colors.foreground },
  lineWithPill: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  pressed: { backgroundColor: theme.colors.surfaceSidebarHover },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    minHeight: 22,
    paddingHorizontal: 6,
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.iconButtonRestingBorder,
    backgroundColor: theme.colors.iconButtonRestingBackground,
    flexShrink: 0,
  },
  pillHover: hoverStyle({ backgroundColor: theme.colors.surface3 }),
  pillWarning: {
    backgroundColor: theme.colors.statusWarningTint,
    borderColor: theme.colors.statusWarning,
  },
  pillDanger: {
    backgroundColor: theme.colors.statusDangerTint,
    borderColor: theme.colors.statusDanger,
  },
  pillTouch: { minHeight: 44, minWidth: 44, paddingHorizontal: theme.spacing[2] },
  pillCount: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  pillCountWarning: { color: theme.colors.statusWarning },
  pillCountDanger: { color: theme.colors.statusDanger },
  outlineInset: { paddingRight: theme.spacing[2] },
  outlineGroup: { marginLeft: theme.spacing[1], paddingBottom: theme.spacing[1] },
  outlineRoot: { marginLeft: theme.spacing[4], marginVertical: theme.spacing[1] },
  outlineGuide: {
    borderLeftWidth: theme.borderWidth[1],
    borderLeftColor: theme.docked ? theme.colors.borderAccent : theme.colors.foregroundExtraMuted,
    paddingLeft: theme.spacing[2] - theme.borderWidth[1],
  },
  outlineGuideLit: { borderLeftColor: theme.colors.foreground },
  helperRow: { flexDirection: "row" },
  helperLine: {
    position: "relative",
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 28,
    borderWidth: theme.borderWidth[1],
    borderColor: "transparent",
    paddingLeft: SIDEBAR_ROW_INSET,
    paddingRight: theme.spacing[1],
    borderRadius: theme.borderRadius.lg,
  },
  helperLineHover: hoverStyle({ backgroundColor: theme.colors.surfaceSidebarHover }),
  lineLit: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
    borderColor: theme.docked ? theme.colors.border : "transparent",
  },
  lineTouch: { minHeight: 44 },
  markSlot: { width: 16, alignItems: "center", justifyContent: "center" },
  titleClip: { flex: 1, minWidth: 0 },
  helperTitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base * (12.5 / 14),
  },
  titleLit: { color: theme.colors.foreground },
  titleOpen: { color: theme.colors.foreground, fontWeight: theme.fontWeight.semibold },
  questionBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.statusWarningTint,
  },
  questionText: { color: theme.colors.statusWarning, fontSize: theme.fontSize.sm },
  tip: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2], maxWidth: "100%" },
}));

export { threadWantsYou, type OpenThread } from "./thread-outline-model";
