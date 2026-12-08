import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  ChevronRight,
  CirclePause,
  Factory,
  Globe,
  LockKeyhole,
  MessageCircleQuestion,
  Pin,
  Repeat2,
  Server,
} from "lucide-react-native";
import {
  ExecutionEnvironmentIcon,
  useExecutionEnvironmentKind,
} from "@/execution-installation/environment-icon";
import { useHosts } from "@/runtime/host-runtime";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import {
  MIN_FOLDABLE_THREADS,
  useWorkspaceThreadRows,
} from "@/components/sidebar/workspace-thread-rows";
import { useAppSettings } from "@/hooks/use-settings";
import { useSidebarWidth } from "@/components/sidebar/sidebar-width";
import {
  selectWorkspaceServiceSummary,
  workspaceServiceLabelKey,
} from "@/components/sidebar/workspace-meta-row";
import { StatusMark } from "@/components/status-mark";
import { useWorkspaceQueueCount } from "@/message-queue/workspace-queue-count";
import { useWorkspaceOpenQuestionCount } from "@/open-questions/workspace-count";
import { useWorkspaceSubagentCount } from "@/subagents/workspace-count";
import {
  ChecklistProgressFlower,
  formatChecklistProgressDetail,
} from "@/task-checklist/progress-flower";
import { reviewWaitSummary, showsReviewWait } from "@/task-checklist/review-wait";
import { useWorkspaceReviewTasks } from "@/task-checklist/use-workspace-review-tasks";
import { useWorkspaceChecklistProgress } from "@/task-checklist/workspace-progress";
import { resolveWorkspaceScriptLink } from "@/utils/workspace-script-links";
import { shouldRenderSyncedStatusLoader } from "@/utils/status-loader";
import {
  FACTORY_MANAGED_EXPLANATION,
  useFactoryMembership,
} from "@/workspace/lifecycle/factory-membership";
import { useWorkspaceScheduleState } from "@/workspace/lifecycle/scheduled";
import {
  SYSTEM_MANAGED_EXPLANATION,
  useSystemManaged,
} from "@/workspace/lifecycle/system-membership";
import type { Theme } from "@/styles/theme";

const ThemedCirclePause = withUnistyles(CirclePause);
const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedFactory = withUnistyles(Factory);
const ThemedGlobe = withUnistyles(Globe);
const ThemedLock = withUnistyles(LockKeyhole);
const ThemedQuestion = withUnistyles(MessageCircleQuestion);
const ThemedPin = withUnistyles(Pin);
const ThemedRepeat = withUnistyles(Repeat2);
const ThemedServer = withUnistyles(Server);

const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const warningColor = (theme: Theme) => ({ color: theme.colors.statusWarning });
const dangerColor = (theme: Theme) => ({ color: theme.colors.statusDanger });

function IconLegendRow({
  label,
  testID,
  children,
}: {
  label: string;
  testID: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.row} testID={testID}>
      <View style={styles.iconSlot}>{children}</View>
      <Text style={styles.text} numberOfLines={2}>
        {label}
      </Text>
    </View>
  );
}

function StatusIconRow({ workspace }: { workspace: SidebarWorkspaceEntry }) {
  const { t } = useTranslation();
  const reviewTasks = useWorkspaceReviewTasks(workspace.serverId, workspace.workspaceId);
  const { statusBucket } = workspace;

  if (shouldRenderSyncedStatusLoader({ bucket: statusBucket })) {
    return (
      <IconLegendRow
        label={t("sidebar.statusBucket.working")}
        testID="hover-card-icon-status-running"
      >
        <StatusMark state="running" surface="popover" />
      </IconLegendRow>
    );
  }
  if (statusBucket === "needs_input") {
    return (
      <IconLegendRow
        label={t("sidebar.statusBucket.needsInput")}
        testID="hover-card-icon-status-needs-input"
      >
        <StatusMark state="needs_input" surface="popover" />
      </IconLegendRow>
    );
  }
  if (showsReviewWait(statusBucket, reviewTasks.length)) {
    const summary = reviewWaitSummary(reviewTasks);
    const firstTitle = summary.rows[0]?.title;
    const label = firstTitle ? `${summary.heading}: ${firstTitle}` : summary.heading;
    return (
      <IconLegendRow label={label} testID="hover-card-icon-status-review">
        <StatusMark state="waiting" surface="popover" />
      </IconLegendRow>
    );
  }
  if (statusBucket === "attention") {
    return (
      <IconLegendRow
        label={t("sidebar.statusBucket.readyToReview")}
        testID="hover-card-icon-status-attention"
      >
        <StatusMark state="attention" surface="popover" />
      </IconLegendRow>
    );
  }
  if (statusBucket === "failed") {
    return (
      <IconLegendRow
        label={t("sidebar.statusBucket.failed")}
        testID="hover-card-icon-status-failed"
      >
        <StatusMark state="failed" surface="popover" />
      </IconLegendRow>
    );
  }
  return null;
}

/** Explains the row's thread count ("3 ⌄"), drawn as on the row: the count and a caret. */
function ThreadFoldIconRow({ workspace }: { workspace: SidebarWorkspaceEntry }) {
  const { t } = useTranslation();
  const rows = useWorkspaceThreadRows(workspace.serverId, workspace.workspaceId);
  if (rows.length < MIN_FOLDABLE_THREADS) return null;
  return (
    <IconLegendRow
      label={t("sidebar.threads.foldHint", { count: rows.length })}
      testID="hover-card-icon-threads"
    >
      <View style={styles.threadCount}>
        <Text style={styles.threadCountText}>{rows.length}</Text>
        <ThemedChevronRight size={10} uniProps={mutedColor} />
      </View>
    </IconLegendRow>
  );
}

function LifecycleIconRows({ workspace }: { workspace: SidebarWorkspaceEntry }) {
  const scheduled = useWorkspaceScheduleState(workspace.serverId, workspace.workspaceId);
  const membership = useFactoryMembership(workspace.serverId, workspace.workspaceId);
  const systemManaged = useSystemManaged(workspace.serverId, workspace.workspaceId);
  const factory = Boolean(membership);
  const hideFactory = Boolean(
    workspace.factoryMembership?.installationId.startsWith("project-factory:"),
  );
  const locked = workspace.protected && !factory;
  const protectedLabel = systemManaged ? SYSTEM_MANAGED_EXPLANATION : "Protected";

  return (
    <>
      {locked ? (
        <IconLegendRow label={protectedLabel} testID="hover-card-icon-protected">
          <ThemedLock size={12} uniProps={mutedColor} />
        </IconLegendRow>
      ) : null}
      {factory && !hideFactory ? (
        <IconLegendRow label={FACTORY_MANAGED_EXPLANATION} testID="hover-card-icon-factory">
          <ThemedFactory size={12} uniProps={mutedColor} />
        </IconLegendRow>
      ) : null}
      {scheduled === "paused" ? (
        <IconLegendRow label="Paused" testID="hover-card-icon-paused">
          <ThemedCirclePause size={12} uniProps={mutedColor} />
        </IconLegendRow>
      ) : null}
      {scheduled && scheduled !== "paused" ? (
        <IconLegendRow label="Scheduled" testID="hover-card-icon-scheduled">
          <ThemedRepeat size={12} uniProps={mutedColor} />
        </IconLegendRow>
      ) : null}
    </>
  );
}

function ActivityIconRows({ workspace }: { workspace: SidebarWorkspaceEntry }) {
  const { t } = useTranslation();
  const {
    settings: { sidebarRowItems },
  } = useAppSettings();
  const width = useSidebarWidth();
  const badgesVisible = sidebarRowItems.activityBadges && width >= 280;
  const openQuestions = useWorkspaceOpenQuestionCount(workspace.serverId, workspace.workspaceId);
  const queuedMessages = useWorkspaceQueueCount(workspace.serverId, workspace.workspaceId);
  const activeSubagents = useWorkspaceSubagentCount(workspace.serverId, workspace.workspaceId);
  const checklistProgress = useWorkspaceChecklistProgress(
    workspace.serverId,
    workspace.workspaceId,
  );

  return (
    <>
      {badgesVisible && openQuestions > 0 ? (
        <IconLegendRow
          label={`${openQuestions} open ${openQuestions === 1 ? "question" : "questions"}`}
          testID="hover-card-icon-open-questions"
        >
          <ThemedQuestion size={12} uniProps={warningColor} />
        </IconLegendRow>
      ) : null}
      {badgesVisible && queuedMessages > 0 ? (
        <IconLegendRow
          label={`${queuedMessages} queued ${queuedMessages === 1 ? "message" : "messages"}`}
          testID="hover-card-icon-queue"
        >
          <View style={styles.codeBadge}>
            <Text style={styles.codeBadgeText}>Q{queuedMessages}</Text>
          </View>
        </IconLegendRow>
      ) : null}
      {badgesVisible && activeSubagents > 0 ? (
        <IconLegendRow
          label={`${activeSubagents} active ${activeSubagents === 1 ? "subagent" : "subagents"}`}
          testID="hover-card-icon-subagents"
        >
          <View style={styles.codeBadge}>
            <Text style={styles.codeBadgeText}>A{activeSubagents}</Text>
          </View>
        </IconLegendRow>
      ) : null}
      {sidebarRowItems.activityBadges && checklistProgress ? (
        <IconLegendRow
          label={formatChecklistProgressDetail(checklistProgress, t)}
          testID="hover-card-icon-checklist"
        >
          <ChecklistProgressFlower {...checklistProgress} size={14} tooltip={false} />
        </IconLegendRow>
      ) : null}
    </>
  );
}

function RunningServiceFallbackRow({ workspace }: { workspace: SidebarWorkspaceEntry }) {
  const { t } = useTranslation();
  const service = selectWorkspaceServiceSummary(workspace.scripts);
  if (!service) return null;
  // WorkspacePreviewRows already renders a Globe row for scripts with public preview links.
  const hasPublicPreview = workspace.scripts.some((script) =>
    resolveWorkspaceScriptLink({ script, activeConnection: null }).targets.some(
      (link) => link.kind === "public",
    ),
  );
  if (hasPublicPreview) return null;
  return (
    <IconLegendRow
      label={t(workspaceServiceLabelKey(service), { name: service.name })}
      testID="hover-card-icon-service"
    >
      <ThemedGlobe size={12} uniProps={service.health === "unhealthy" ? dangerColor : mutedColor} />
    </IconLegendRow>
  );
}

/**
 * Renders the environment / host row inside `WorkspaceHoverCard`, using `ExecutionEnvironmentIcon`
 * (monitor-with-key for Host full account access, Box for Dev container) and falling back to
 * `Server` only for non-installation remote hosts.
 */
export function WorkspaceHoverHostRow({ serverId }: { serverId: string }) {
  const hosts = useHosts();
  const host = hosts.find((candidate) => candidate.serverId === serverId);
  const label = host?.label?.trim() || serverId;
  const environmentKind = useExecutionEnvironmentKind(serverId);

  return (
    <View style={styles.row}>
      <View style={styles.iconSlot}>
        {environmentKind ? (
          <ExecutionEnvironmentIcon
            serverId={serverId}
            size={12}
            color="muted"
            keyBackdrop="surface1"
          />
        ) : (
          <ThemedServer size={12} uniProps={mutedColor} />
        )}
      </View>
      <Text style={styles.text} numberOfLines={1} testID="hover-card-workspace-host">
        {label}
      </Text>
    </View>
  );
}

/**
 * Renders one icon-matched explanation row in `WorkspaceHoverCard` for every status, lifecycle,
 * activity, or trailing icon currently shown on the corresponding sidebar workspace row.
 */
export function WorkspaceHoverIconRows({
  workspace,
  showPinMarker = false,
  hasFactoryReview = false,
}: {
  workspace: SidebarWorkspaceEntry;
  showPinMarker?: boolean;
  hasFactoryReview?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      <StatusIconRow workspace={workspace} />
      <ThreadFoldIconRow workspace={workspace} />
      {showPinMarker ? (
        <IconLegendRow label="Pinned" testID="hover-card-icon-pinned">
          <ThemedPin size={12} uniProps={mutedColor} />
        </IconLegendRow>
      ) : null}
      <LifecycleIconRows workspace={workspace} />
      <ActivityIconRows workspace={workspace} />
      {hasFactoryReview ? (
        <IconLegendRow
          label={t("projectFactory.reviewBadge")}
          testID="hover-card-icon-factory-review"
        >
          <Text style={styles.reviewDot}>●</Text>
        </IconLegendRow>
      ) : null}
      <RunningServiceFallbackRow workspace={workspace} />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
  iconSlot: {
    width: 16,
    minHeight: 16,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  text: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
  threadCount: {
    flexDirection: "row",
    alignItems: "center",
  },
  threadCountText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  codeBadge: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.sm,
    paddingHorizontal: 3,
    paddingVertical: 0.5,
    alignItems: "center",
    justifyContent: "center",
  },
  codeBadgeText: {
    color: theme.colors.foregroundMuted,
    fontSize: 10,
    lineHeight: 12,
    fontWeight: theme.fontWeight.medium,
  },
  reviewDot: {
    color: theme.colors.foregroundMuted,
    fontSize: 10,
    lineHeight: 12,
  },
}));
