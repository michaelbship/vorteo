import { useCallback, useMemo } from "react";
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
import { SidebarDisclosureBody } from "./disclosure-body";
import { sidebarIndentStyle } from "./indent";
import { useQuotaHoldSummary } from "@/usage-limit/use-quota-hold-summary";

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
  const rows = useWorkspaceThreadRows(workspace.serverId, workspace.workspaceId);
  const open = useSidebarThreadFoldStore((state) =>
    state.openWorkspaceKeys.has(workspace.workspaceKey),
  );
  if (rows.length < MIN_FOLDABLE_THREADS) return null;
  return (
    <SidebarDisclosureBody expanded={open}>
      <View testID={`sidebar-workspace-threads-${workspace.workspaceKey}`}>
        {rows.map((row) => (
          <WorkspaceThreadLine
            key={row.agentId}
            serverId={workspace.serverId}
            row={row}
            indentLevel={indentLevel + 1}
            onBeforeNavigate={onBeforeNavigate}
          />
        ))}
      </View>
    </SidebarDisclosureBody>
  );
}

function WorkspaceThreadLine({
  serverId,
  row,
  indentLevel,
  onBeforeNavigate,
}: {
  serverId: string;
  row: WorkspaceThreadRow;
  indentLevel: number;
  onBeforeNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const touch = useVortonTouch();
  const word = agentStateWord(row.state, t);
  const title = resolveAgentLabel(row.title) ?? t("sidebar.threads.untitled");
  const wantsYou =
    row.state === "needs_input" || row.state === "failed" || row.state === "attention";
  const migratedBadge = t("sidebar.threads.migratedFromDevBadge");
  const migratedTooltip = t("sidebar.threads.migratedFromDevTooltip");
  // A thread held at a usage limit names its account and when it continues.
  const held = row.state === "quota_held";
  const quotaSummary = useQuotaHoldSummary({
    serverId,
    quotaHold: held
      ? { resetsAt: row.quotaResetsAt ?? undefined, provider: row.quotaProvider ?? undefined }
      : null,
    enabled: held,
  });
  const tooltipLabel = quotaSummary?.heading ?? word;
  const a11yLabel = row.migratedFromDev
    ? `${title}, ${migratedTooltip}, ${tooltipLabel}`
    : `${title}, ${tooltipLabel}`;
  const tipParts: string[] = [];
  if (quotaSummary?.description) tipParts.push(quotaSummary.description);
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
          onPress={handlePress}
          style={[styles.line, touch && styles.lineTouch, sidebarIndentStyle(indentLevel)]}
          highlightStyle={styles.linePressed}
          testID={`sidebar-workspace-thread-${row.agentId}`}
        >
          <View style={styles.markSlot}>
            <StatusMark
              state={row.state}
              surface="surfaceSidebar"
              tone={wantsYou ? "lit" : "calm"}
              testID={`sidebar-workspace-thread-mark-${row.state}`}
            />
          </View>
          <Text style={[styles.title, wantsYou && styles.titleLit]} numberOfLines={1}>
            {title}
          </Text>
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
          <Text style={styles.word} numberOfLines={1}>
            {word}
          </Text>
        </PressHighlight>
      </TooltipTrigger>
      {/* Explains the line's mark with the same mark, as every sidebar icon is explained. */}
      <TooltipContent>
        <View style={styles.tip}>
          <StatusMark state={row.state} surface="popover" />
          <TooltipText
            label={tooltipLabel}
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
