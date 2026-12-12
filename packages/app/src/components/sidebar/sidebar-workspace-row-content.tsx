import { WorkspaceStatusLine } from "./factory-status";
import { useTranslation } from "react-i18next";
import { useProjectFactory } from "./factory-instructions";
import { SIDEBAR_OPTIONAL_MARKS_WIDTH, useSidebarWidth } from "./sidebar-width";
import { WorkspaceLifecycleIndicators } from "@/workspace/lifecycle/indicators";
import {
  ExecutionEnvironmentIcon,
  useHasExecutionEnvironment,
  useExecutionEnvironmentKind,
} from "@/execution-installation/environment-icon";
import {
  WorkspaceChecklistProgress,
  useWorkspaceChecklistProgress,
} from "@/task-checklist/workspace-progress";
import { ReviewWaitIndicator } from "@/task-checklist/review-wait-indicator";
import { useWorkspaceReviewTasks } from "@/task-checklist/use-workspace-review-tasks";
import { showsReviewWait } from "@/task-checklist/review-wait";
import { WorkspaceQueueCount } from "@/message-queue/workspace-queue-count";
import { WorkspaceOpenQuestionCount } from "@/open-questions/workspace-count";
import { WorkspaceSubagentCount } from "@/subagents/workspace-count";

import { memo, useContext, useMemo, useState, type ReactNode } from "react";
import { Text, View, type ViewStyle } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { CircleAlert, Folder, FolderGit2, Monitor, Pin } from "lucide-react-native";
import { sidebarIndent } from "@/components/sidebar/indent";
import { ProjectStatusIndicator } from "@/components/sidebar/project-leading-visual";
import type { SidebarSurfaceBackdrop } from "@/styles/surface-backdrop";
import {
  WorkspaceMetaRow,
  ServiceItem,
  selectWorkspaceServiceSummary,
  type WorkspaceServiceSummary,
} from "@/components/sidebar/workspace-meta-row";
import { WorkspaceHoverCard } from "@/components/workspace-hover-card";
import type { HostBadgeModel } from "@/hosts/appearance";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import {
  hasSidebarWorkspaceTrailing,
  type SidebarWorkspaceTrailing,
} from "@/components/sidebar/workspace-trailing";
import { useAppSettings } from "@/hooks/use-settings";
import { densityIconBox } from "@/styles/density";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { getStatusDotColor } from "@/utils/status-dot-color";
import {
  STATUS_INDICATOR_ALERT_SIZE,
  STATUS_INDICATOR_DOT_SIZE,
  STATUS_INDICATOR_FILLED_DOT_SIZE,
} from "@/utils/status-indicator-geometry";
import { shouldRenderSyncedStatusLoader } from "@/utils/status-loader";
import { StatusRing } from "@/components/status-ring";
import { resolveSidebarWorkspacePrimaryLabel } from "@/components/sidebar/sidebar-workspace-title";
import { WorkspaceLabelChip } from "@/workspace-labels/chip";
import { useWorkspaceLabelDefinitions } from "@/workspace-labels";
import { SIDEBAR_TRAILING_ICON_SLOT } from "./trailing-icon-slot";
import {
  SIDEBAR_LIT_OPACITY,
  SidebarRowToneContext,
  litToneColor,
  useSidebarRowTone,
} from "./row-tone";

import { useWorkspaceScheduleState } from "@/workspace/lifecycle/scheduled";
import {
  FACTORY_MANAGED_EXPLANATION,
  useFactoryMembership,
} from "@/workspace/lifecycle/factory-membership";
import {
  SYSTEM_MANAGED_EXPLANATION,
  useSystemManaged,
} from "@/workspace/lifecycle/system-membership";
import {
  resolveWorkspaceRowBudget,
  SidebarProjectDepthContext,
  SidebarWorkspaceBudgetContext,
  SidebarWorkspaceMetricsContext,
  useSidebarWorkspaceBudget,
  useWorkspaceRowMode,
} from "./workspace-row-budget";
import {
  SidebarWorkspaceFlexibleDetail,
  SidebarWorkspaceTrailingMarks,
} from "./workspace-menu-reveal";

export { SIDEBAR_WORKSPACE_HOVER_GROUP, SIDEBAR_CALM_OPACITY } from "./row-tone";
export {
  SidebarWorkspaceMenuReveal,
  SidebarWorkspaceTrailingActionSlot,
} from "./workspace-menu-reveal";

/** Rows stay at full strength only when they want the owner's eye. */
const ATTENTION_BUCKETS = new Set<SidebarWorkspaceEntry["statusBucket"]>([
  "needs_input",
  "attention",
  "failed",
]);

/**
 * The sidebar's calm look: a row that is not open, not hovered and not asking for anything
 * takes the Standing workspaces' muted text and icons, so the rows that need attention stand out.
 * Workspace rows pass `hovered: false` and lift the calm look with CSS group hover instead, so it
 * settles when the list moves under a resting cursor.
 */
export function isSidebarRowCalm(input: {
  selected?: boolean;
  hovered: boolean;
  bucket?: SidebarWorkspaceEntry["statusBucket"] | null;
}): boolean {
  if (input.selected || input.hovered) return false;
  return !(input.bucket && ATTENTION_BUCKETS.has(input.bucket));
}

// The pin marker beside a pinned workspace in its home location.
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});
const managedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundExtraMuted,
});
const managedAlertMapping = (theme: Theme) => ({
  color: theme.colors.surface0,
  fill: theme.colors.foregroundExtraMuted,
});

const needsInputColorMapping = (theme: Theme) => ({
  color: theme.colors.surface0,
  fill: getStatusDotColor({ theme, bucket: "needs_input" }) ?? undefined,
});

const ThemedCircleAlert = withUnistyles(CircleAlert);
const ThemedPin = withUnistyles(Pin);

/**
 * Wraps a workspace row in its hover card and owns its context-menu state. The row's fill, title
 * strength, calm-tone lift, knockout backdrops and kebab reveal all follow CSS hover, so nothing
 * here tracks the pointer.
 */
export function SidebarWorkspaceRowFrame({
  workspace,
  isDragging = false,
  showPinMarker = false,
  indentLevel = 0,
  children,
}: {
  workspace: SidebarWorkspaceEntry;
  isDragging?: boolean;
  showPinMarker?: boolean;
  children: (input: {
    contextMenuOpen: boolean;
    onContextMenuOpenChange: (open: boolean) => void;
    indentLevel: number;
    rowInset: number;
  }) => ReactNode;
  indentLevel?: number;
}) {
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const { t } = useTranslation();
  const width = useSidebarWidth();
  const { fontSize, statusWidth } = useContext(SidebarWorkspaceMetricsContext);
  const mode = useWorkspaceRowMode();
  const rootDepth = useContext(SidebarProjectDepthContext);
  const scheduled = Boolean(useWorkspaceScheduleState(workspace.serverId, workspace.workspaceId));
  const membership = useFactoryMembership(workspace.serverId, workspace.workspaceId);
  const systemManaged = useSystemManaged(workspace.serverId, workspace.workspaceId);
  const host = useExecutionEnvironmentKind(workspace.serverId) === "host";
  const factoryReview = useFactoryReviewMark(workspace);
  const protection = membership
    ? !workspace.factoryMembership?.installationId.startsWith("project-factory:")
    : workspace.protected === true;
  const {
    settings: { sidebarRowItems },
  } = useAppSettings();
  const service = selectWorkspaceServiceSummary(workspace.scripts);
  const optional = width >= SIDEBAR_OPTIONAL_MARKS_WIDTH;
  const checklist = useWorkspaceChecklistProgress(workspace.serverId, workspace.workspaceId);
  const checklistShown = sidebarRowItems.activityBadges && checklist && checklist.total > 0;
  const optionalWidth = optional ? [service, checklistShown].filter(Boolean).length * 24 : 0;
  const depth = rootDepth.logical + indentLevel;
  const layout = useMemo(
    () =>
      resolveWorkspaceRowBudget({
        width,
        fontSize,
        depth,
        mode,
        statusWidth,
        scheduled,
        info: { pin: showPinMarker, protection, host, factoryReview },
        optionalWidth,
      }),
    [
      width,
      fontSize,
      depth,
      mode,
      statusWidth,
      scheduled,
      showPinMarker,
      protection,
      host,
      factoryReview,
      optionalWidth,
    ],
  );
  const systemProtectionLabel = systemManaged ? SYSTEM_MANAGED_EXPLANATION : "Protected workspace";
  const protectionLabel = membership ? FACTORY_MANAGED_EXPLANATION : systemProtectionLabel;
  const budget = useMemo(() => {
    const infoLabels = {
      pin: t("sidebar.pinned.title"),
      protection: protectionLabel,
      factoryReview: t("projectFactory.reviewBadge"),
    };
    const hiddenLabels = layout.hidden
      .filter((mark) => mark !== "host")
      .map((mark) => infoLabels[mark]);
    return { layout, hiddenLabels, checklistProgress: checklist };
  }, [checklist, layout, protectionLabel, t]);

  return (
    <SidebarWorkspaceBudgetContext.Provider value={budget}>
      <WorkspaceHoverCard
        workspace={workspace}
        prHint={workspace.prHint}
        isDragging={isDragging}
        disabled={contextMenuOpen}
        showPinMarker={showPinMarker}
      >
        {children({
          contextMenuOpen,
          onContextMenuOpenChange: setContextMenuOpen,
          indentLevel: Math.max(0, layout.depth - rootDepth.applied),
          rowInset: layout.rowInset,
        })}
      </WorkspaceHoverCard>
    </SidebarWorkspaceBudgetContext.Provider>
  );
}

function WorkspaceActivityBadges({
  serverId,
  workspaceId,
  visible,
}: {
  serverId: string;
  workspaceId: string;
  visible: boolean;
}) {
  if (!visible) return null;
  return (
    <>
      <WorkspaceOpenQuestionCount serverId={serverId} workspaceId={workspaceId} />
      <WorkspaceQueueCount serverId={serverId} workspaceId={workspaceId} />
      <WorkspaceSubagentCount serverId={serverId} workspaceId={workspaceId} />
    </>
  );
}

function visibleHostBadge(installedEnvironment: boolean, badge: HostBadgeModel | null | undefined) {
  return installedEnvironment ? null : (badge ?? null);
}

export const SidebarWorkspaceRowContent = memo(function SidebarWorkspaceRowContent({
  workspace,
  hostBadge,
  leadingProjectName = null,
  leadingProjectIconDataUri = null,
  backdrop,
  isLoading,
  isCreating = false,
  shortcutNumber = null,
  showShortcutBadge = false,
  reserveIdleStatusIndicatorSpace = true,
  selected = false,
  children,
}: {
  /** The open workspace keeps full strength. */
  selected?: boolean;
  workspace: SidebarWorkspaceEntry;
  hostBadge?: HostBadgeModel | null;
  /** Hoisted rows use their project icon as the leading visual because no project row contains them. */
  leadingProjectName?: string | null;
  leadingProjectIconDataUri?: string | null;
  serviceSummary?: WorkspaceServiceSummary | null;
  /** The row's resting background, so the project status badge can knock out of it. */
  backdrop: SidebarSurfaceBackdrop;
  isLoading: boolean;
  isCreating?: boolean;
  shortcutNumber?: number | null;
  showShortcutBadge?: boolean;
  /** Keep the empty leading slot when the workspace has no active status. */
  reserveIdleStatusIndicatorSpace?: boolean;
  children?: ReactNode;
}) {
  const {
    settings: { workspaceTitleSource, workspaceStatusLine },
  } = useAppSettings();
  const workspaceLabel = resolveSidebarWorkspacePrimaryLabel({
    workspace,
    workspaceTitleSource,
  });

  const installedEnvironment = useHasExecutionEnvironment(workspace.serverId);
  const width = useSidebarWidth();
  // Bright text and icons mean something to review, so hover never brightens a row.
  const calm = isSidebarRowCalm({ selected, hovered: false, bucket: workspace.statusBucket });
  const layout = useSidebarWorkspaceBudget()?.layout;
  const titleWidth = layout?.titleWidth ?? 48;
  const titleGap = layout && inlineUnistylesStyle({ gap: layout.titleGap });
  const workspaceBranchTextStyle = useMemo(
    () => [
      styles.workspaceBranchText,
      { minWidth: titleWidth },
      isCreating && styles.workspaceBranchTextCreating,
      calm && styles.managedText,
    ],
    [isCreating, calm, titleWidth],
  );

  return (
    <SidebarRowToneContext.Provider value={calm ? "calm" : "lit"}>
      <View style={styles.workspaceRowContent}>
        <View style={[styles.workspaceRowMain, styles.alignedRow, titleGap]}>
          {leadingProjectName ? (
            <ProjectStatusIndicator
              iconDataUri={leadingProjectIconDataUri}
              displayName={leadingProjectName}
              projectViewKey={workspace.projectViewKey}
              statusBucket={workspace.statusBucket}
              backdrop={backdrop}
              loading={isLoading}
              testID={`sidebar-row-project-icon-${workspace.workspaceKey}`}
            />
          ) : (
            <WorkspaceStatusIndicator
              serverId={workspace.serverId}
              workspaceId={workspace.workspaceId}
              bucket={workspace.statusBucket}
              workspaceKind={workspace.workspaceKind}
              loading={isLoading}
              reserveIdleSpace={reserveIdleStatusIndicatorSpace}
              muted={calm}
              lit={!calm}
              focusPassiveMarks={width >= SIDEBAR_OPTIONAL_MARKS_WIDTH}
            />
          )}
          <View style={styles.workspaceContentColumn}>
            <View style={[styles.workspaceTitleRow, styles.alignedRow, titleGap]}>
              <Text style={workspaceBranchTextStyle} numberOfLines={1}>
                {workspaceLabel}
              </Text>
              <View style={[sidebarWorkspaceRowStyles.rowRight, styles.alignedActions]}>
                {children}
              </View>
            </View>
            <WorkspaceStatusLine workspace={workspace} enabled={workspaceStatusLine === "always"} />
            <WorkspaceMetaRow
              currentBranch={workspace.currentBranch}
              projectName={leadingProjectName}
              hostBadge={visibleHostBadge(installedEnvironment, hostBadge)}
              prHint={workspace.prHint}
              serviceSummary={null}
            />
          </View>
        </View>
        {showShortcutBadge && shortcutNumber !== null ? (
          <View style={styles.shortcutBadgeOverlay} pointerEvents="none">
            <SidebarWorkspaceShortcutBadge number={shortcutNumber} />
          </View>
        ) : null}
      </View>
    </SidebarRowToneContext.Provider>
  );
});

export function WorkspaceStatusIndicator({
  serverId,
  workspaceId,
  bucket,
  workspaceKind,
  loading = false,
  reserveIdleSpace = true,
  muted = false,
  lit = false,
  focusPassiveMarks = true,
}: {
  serverId: string;
  workspaceId: string;
  bucket: SidebarWorkspaceEntry["statusBucket"];
  workspaceKind: SidebarWorkspaceEntry["workspaceKind"];
  loading?: boolean;
  reserveIdleSpace?: boolean;
  muted?: boolean;
  /** A row that wants attention: neutral icons take the title's color and strength. */
  lit?: boolean;
  focusPassiveMarks?: boolean;
}) {
  const litStyle = lit ? styles.litIcon : undefined;
  const reviewTasks = useWorkspaceReviewTasks(serverId, workspaceId);
  // Busy is the only status that moves, and it is the ring rather than a dot for the same
  // reason it is a dot elsewhere: every status in the sidebar sits in this one slot, so busy
  // has to fill it without displacing anything. A row starting up and a row working are both
  // busy, so they share the ring and differ only in testID. Sidebar rows always use the quiet
  // foreground ring, not the colored agent ring: a list full of working agents should hum, not
  // blink blue at you.
  if (loading) {
    return <WorkspaceStatusRing testID="workspace-status-indicator-loading" muted={muted} />;
  }

  if (shouldRenderSyncedStatusLoader({ bucket })) {
    return (
      <WorkspaceStatusRing
        testID="workspace-status-indicator-running"
        muted={muted}
        lit={lit}
        takesLitStrength
      />
    );
  }

  if (bucket === "needs_input") {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-needs_input">
        <ThemedCircleAlert
          size={STATUS_INDICATOR_ALERT_SIZE}
          uniProps={muted ? managedAlertMapping : needsInputColorMapping}
        />
      </View>
    );
  }

  // An idle thread waiting on a Review item, such as a Builds delivery, is not ready yet.
  if (showsReviewWait(bucket, reviewTasks.length)) {
    // On web the calm hourglass paints `currentColor`, which this wrapper sets (see row-tone).
    return (
      <View style={[litStyle, muted && styles.calmIconColor]}>
        <ReviewWaitIndicator
          tasks={reviewTasks}
          focusable={focusPassiveMarks}
          muted={muted}
          slotStyle={styles.workspaceStatusDot}
        />
      </View>
    );
  }

  if (bucket === "attention") {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-attention">
        <View style={[styles.standaloneStatusDot, muted && styles.managedStatusDot]} />
      </View>
    );
  }

  if (bucket === "done") {
    // An idle row still gets a dot rather than an empty slot. Nested rows are marked as
    // workspaces by indentation alone, and with nothing in the leading slot the rail has no
    // edge to read against — a workspace carrying its own glyph starts looking like a project
    // header. The dot is muted to half opacity so it holds the rail without reporting status.
    return reserveIdleSpace ? (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-done">
        <View style={styles.idleStatusDot} />
      </View>
    ) : null;
  }

  return <KindStatusIcon bucket={bucket} workspaceKind={workspaceKind} muted={muted} lit={lit} />;
}

/**
 * The busy ring, in the row's own tone: the calm color on a calm row, the title's color and
 * strength on a lit one, turning at the sidebar's slower tempo so a list of working rows stays
 * quiet.
 */
function WorkspaceStatusRing({
  testID,
  muted,
  lit = false,
  takesLitStrength = false,
}: {
  testID: string;
  muted: boolean;
  lit?: boolean;
  takesLitStrength?: boolean;
}) {
  return (
    <View style={styles.workspaceStatusDot} testID={testID}>
      <View style={[styles.workspaceStatusRing, takesLitStrength && lit && styles.litIcon]}>
        <StatusRing variant="task" tone={muted ? "calm" : undefined} tempo="calm" />
      </View>
    </View>
  );
}

/** A workspace's kind glyph with its status dot, for buckets without a glyph of their own. */
function KindStatusIcon({
  bucket,
  workspaceKind,
  muted,
  lit,
}: {
  bucket: SidebarWorkspaceEntry["statusBucket"];
  workspaceKind: SidebarWorkspaceEntry["workspaceKind"];
  muted: boolean;
  lit: boolean;
}) {
  let KindIcon = ThemedFolder;
  if (workspaceKind === "local_checkout") KindIcon = ThemedMonitor;
  else if (workspaceKind === "worktree") KindIcon = ThemedFolderGit2;
  const dotColorStyle = getStatusDotColorStyle(bucket);
  return (
    <View style={styles.workspaceStatusDot} testID={`workspace-status-indicator-${bucket}`}>
      <View style={lit ? styles.litIcon : undefined}>
        <KindIcon size={14} uniProps={muted ? managedColorMapping : litToneColor} />
      </View>
      {dotColorStyle ? (
        <StatusDotOverlay dotColorStyle={muted ? styles.managedStatusDot : dotColorStyle} />
      ) : null}
    </View>
  );
}

function StatusDotOverlay({ dotColorStyle }: { dotColorStyle: ViewStyle }) {
  return <View style={[styles.statusDotOverlay, dotColorStyle]} />;
}

function getStatusDotColorStyle(bucket: SidebarStateBucket) {
  switch (bucket) {
    case "needs_input":
      return styles.statusDotNeedsInput;
    case "failed":
      return styles.statusDotFailed;
    case "running":
      return styles.statusDotRunning;
    case "attention":
      return styles.statusDotAttention;
    case "done":
      return null;
  }
}

export const sidebarWorkspaceRowStyles = StyleSheet.create((theme) => ({
  // Project children sit one hierarchy level inside the project heading. Keep the
  // full-width row background while making the parent-child hierarchy visible.
  projectIndented: { paddingLeft: sidebarIndent(1) },
  // How far a workspace row sits inside the group header above it — a project row or a
  // status group header. Both groupings share this one indent, so every grouped workspace row
  // in the sidebar sits on the same rail regardless of how the list is grouped. Pinned rows
  // indent from the Pinned header the same way.
  //
  // It is row padding rather than a margin on the list, because the row's hover and selected
  // backgrounds have to keep spanning the group's full width. Indenting the container instead
  // pulls the highlight in with the content and the row stops lining up with its header.
  rowIndented: {
    paddingLeft: theme.spacing[2] + theme.spacing[2],
  },
  rowRight: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    // Let the label rail give up its intrinsic width before the title truncates.
    flexShrink: 1000,
    minWidth: "auto",
  },
  shortcutBadge: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: theme.spacing[1],
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.surface2,
    backgroundColor: theme.colors.surface0,
    flexShrink: 0,
  },
  shortcutBadgeText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    lineHeight: 14,
  },
  hidden: { opacity: 0 },
}));

export function SidebarWorkspaceShortcutBadge({ number }: { number: number }) {
  return (
    <View style={sidebarWorkspaceRowStyles.shortcutBadge}>
      <Text style={sidebarWorkspaceRowStyles.shortcutBadgeText}>{number}</Text>
    </View>
  );
}

export type SidebarWorkspaceTrailingPresentation = "visible" | "hidden" | "absent";

/**
 * Shared visibility for project and status grouping. `showKebab` means the row offers the kebab;
 * `SidebarWorkspaceMenuReveal` gives it a dedicated slot after the trailing marks.
 */
export function resolveTrailingActionVisibility({
  workspace,
  trailing,
  hasArchiveAction,
  isTouchPlatform,
  showShortcut,
}: {
  workspace: SidebarWorkspaceEntry;
  trailing: SidebarWorkspaceTrailing;
  hasArchiveAction: boolean;
  isTouchPlatform: boolean;
  showShortcut: boolean;
}): {
  trailingPresentation: SidebarWorkspaceTrailingPresentation;
  showKebab: boolean;
  /** The row keeps the kebab's place at its edge, so its marks never move. */
  reserveMenuSpace: boolean;
  renderSlot: boolean;
} {
  const hasTrailing = hasSidebarWorkspaceTrailing({ workspace, trailing });
  const reserveMenuSpace = hasArchiveAction && !isTouchPlatform;
  const showKebab = reserveMenuSpace && !showShortcut;
  let trailingPresentation: SidebarWorkspaceTrailingPresentation = "absent";
  if (hasTrailing) trailingPresentation = showShortcut ? "hidden" : "visible";
  return {
    trailingPresentation,
    showKebab,
    reserveMenuSpace,
    renderSlot: true,
  };
}

export function SidebarWorkspaceTrailingDetails({
  workspace,
  showPinMarker = false,
}: {
  workspace: SidebarWorkspaceEntry;
  /** Marks a pinned workspace in its home location; its copy under Pinned needs no marker. */
  showPinMarker?: boolean;
}) {
  const {
    settings: { sidebarRowItems },
  } = useAppSettings();
  const width = useSidebarWidth();
  const budget = useSidebarWorkspaceBudget();
  const layout = budget?.layout;
  const pin = layout?.info.pin ?? showPinMarker;
  const showOptionalMarks = width >= SIDEBAR_OPTIONAL_MARKS_WIDTH;
  const { activityBadges, labels: showLabels } = sidebarRowItems;
  const { serverId, workspaceId, workspaceKey, scripts } = workspace;
  const checklist = budget?.checklistProgress;
  const labels = useWorkspaceLabelDefinitions(workspace.serverId, workspace.labels);
  const leading = useMemo(
    () =>
      pin ? (
        <View style={styles.fixedMark} testID={`sidebar-workspace-pin-marker-${workspaceKey}`}>
          <ThemedPin size={ICON_SIZE.sm} uniProps={foregroundMutedColorMapping} />
        </View>
      ) : null,
    [pin, workspaceKey],
  );
  const showActivityBadges = activityBadges && showOptionalMarks;
  const activity = useMemo(
    () =>
      showActivityBadges ? (
        <WorkspaceActivityBadges serverId={serverId} workspaceId={workspaceId} visible />
      ) : null,
    [serverId, showActivityBadges, workspaceId],
  );
  const labelChips = useMemo(
    () =>
      showLabels && labels.length > 0
        ? labels.map((label) => <WorkspaceLabelChip key={label.name} label={label} />)
        : null,
    [labels, showLabels],
  );
  const showFactoryReview = layout?.info.factoryReview === true;
  const trailing = useMemo(
    () => (showFactoryReview ? <FactoryReviewBadge /> : null),
    [showFactoryReview],
  );
  const optionalTrailing = useMemo(() => {
    if (!showOptionalMarks) return null;
    const service = selectWorkspaceServiceSummary(scripts);
    return (
      <>
        {service ? <ServiceItem summary={service} iconOnly /> : null}
        {activityBadges && checklist ? (
          <WorkspaceChecklistProgress
            serverId={serverId}
            workspaceId={workspaceId}
            progress={checklist}
          />
        ) : null}
      </>
    );
  }, [activityBadges, checklist, scripts, serverId, showOptionalMarks, workspaceId]);

  return (
    <SidebarWorkspaceTrailingMarks
      leading={leading}
      activity={activity}
      labels={labelChips}
      trailing={trailing}
      optionalTrailing={optionalTrailing}
    >
      {layout?.info.host !== false ? (
        <ExecutionEnvironmentIcon
          serverId={workspace.serverId}
          hostOnly
          columnWidth={SIDEBAR_TRAILING_ICON_SLOT}
        />
      ) : null}
      <WorkspaceLifecycleIndicators
        workspace={workspace}
        focusPassiveMarks={showOptionalMarks}
        showProtection={layout?.info.protection ?? true}
        hideFactory={Boolean(
          workspace.factoryMembership?.installationId.startsWith("project-factory:"),
        )}
      />
    </SidebarWorkspaceTrailingMarks>
  );
}

export function SidebarWorkspaceTrailingActionBase({
  presentation,
  children,
}: {
  presentation: SidebarWorkspaceTrailingPresentation;
  children: ReactNode;
}) {
  const lit = useSidebarRowTone() === "lit";
  if (presentation === "absent") return null;
  return (
    <SidebarWorkspaceFlexibleDetail
      style={[lit && styles.litIcon, presentation === "hidden" && sidebarWorkspaceRowStyles.hidden]}
    >
      {children}
    </SidebarWorkspaceFlexibleDetail>
  );
}

/**
 * The surface behind a revealed kebab. It shows while the row is hovered, so it paints the row's
 * hover fill over a resting backdrop, which is all the row reports; while its menu is open the
 * pointer is elsewhere, so it paints the row's resting backdrop.
 */
export function sidebarMenuBackdrop(
  backdrop: SidebarSurfaceBackdrop,
  menuOpen: boolean,
): SidebarSurfaceBackdrop {
  if (menuOpen || backdrop !== "surfaceSidebar") return backdrop;
  return "surfaceSidebarHover";
}

function useFactoryReviewMark(workspace: SidebarWorkspaceEntry) {
  const state = useProjectFactory(
    workspace.serverId,
    workspace.projectId ?? "",
    Boolean(
      workspace.factoryMembership?.installationId.startsWith("project-factory:") ||
      workspace.systemMembership?.role === "optimization-runner",
    ),
  );
  const role = state.data?.roles.find(
    (candidate) => candidate.workspaceId === workspace.workspaceId,
  );
  return Boolean(role?.instructions && role.instructions.review !== "none");
}

function FactoryReviewBadge() {
  const { t } = useTranslation();
  return (
    <View style={styles.fixedMark}>
      <Text accessibilityLabel={t("projectFactory.reviewBadge")}>●</Text>
    </View>
  );
}

// The status dot centres on the title's first line, so both share its line height.
const TITLE_LINE_HEIGHT = 20;

const styles = StyleSheet.create((theme) => ({
  alignedRow: { alignItems: "center" },
  alignedActions: { alignItems: "center", gap: 4 },
  fixedMark: { width: SIDEBAR_TRAILING_ICON_SLOT, flexShrink: 0, alignItems: "center" },
  serviceSlot: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  workspaceRowContent: {
    position: "relative",
  },
  workspaceRowMain: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    width: "100%",
  },
  workspaceContentColumn: {
    flex: 1,
    minWidth: 0,
  },
  workspaceTitleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  shortcutBadgeOverlay: {
    position: "absolute",
    top: 1,
    right: 0,
  },
  workspaceStatusDot: {
    position: "relative",
    width: densityIconBox("md"),
    height: TITLE_LINE_HEIGHT,
    borderRadius: theme.borderRadius.full,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  // Shrinks the shared status ring for the dense sidebar list without changing its geometry
  // elsewhere (tabs, composer, checklist), where it keeps its full size.
  workspaceStatusRing: {
    transform: [{ scale: 0.8 }],
  },
  statusDotOverlay: {
    position: "absolute",
    right: 0,
    bottom: 0,
    width: STATUS_INDICATOR_DOT_SIZE,
    height: STATUS_INDICATOR_DOT_SIZE,
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
  },
  standaloneStatusDot: {
    width: STATUS_INDICATOR_FILLED_DOT_SIZE,
    height: STATUS_INDICATOR_FILLED_DOT_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: getStatusDotColor({ theme, bucket: "attention" }) ?? undefined,
  },
  idleStatusDot: {
    width: STATUS_INDICATOR_FILLED_DOT_SIZE,
    height: STATUS_INDICATOR_FILLED_DOT_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foregroundExtraMuted,
    opacity: 0.3,
  },
  workspaceBranchText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: "400",
    lineHeight: TITLE_LINE_HEIGHT,
    opacity: 0.76,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "auto",
    minWidth: 0,
  },
  workspaceBranchTextCreating: {
    opacity: 0.92,
  },
  managedText: { color: theme.colors.foregroundExtraMuted, opacity: 1 },
  litIcon: { opacity: SIDEBAR_LIT_OPACITY },
  // A hovered calm row takes the lit look through CSS group hover, matching what the lit styles
  // above paint at rest: the title's color and strength, and the lit icon opacity.
  /** The CSS color a calm `currentColor` icon paints with on web; native colors come from props. */
  calmIconColor: { _web: { color: theme.colors.foregroundExtraMuted } },

  managedStatusDot: {
    width: STATUS_INDICATOR_FILLED_DOT_SIZE,
    height: STATUS_INDICATOR_FILLED_DOT_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foregroundExtraMuted,
  },
  statusDotNeedsInput: {
    backgroundColor: getStatusDotColor({ theme, bucket: "needs_input" }) ?? undefined,
    borderColor: theme.colors.surface0,
  },
  statusDotFailed: {
    backgroundColor: getStatusDotColor({ theme, bucket: "failed" }) ?? undefined,
    borderColor: theme.colors.surface0,
  },
  statusDotRunning: {
    backgroundColor: getStatusDotColor({ theme, bucket: "running" }) ?? undefined,
    borderColor: theme.colors.surface0,
  },
  statusDotAttention: {
    backgroundColor: getStatusDotColor({ theme, bucket: "attention" }) ?? undefined,
    borderColor: theme.colors.surface0,
  },
}));

const ThemedMonitor = withUnistyles(Monitor);
const ThemedFolderGit2 = withUnistyles(FolderGit2);
const ThemedFolder = withUnistyles(Folder);
