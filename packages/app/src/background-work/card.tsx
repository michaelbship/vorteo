import type { AgentBackgroundWorkItem } from "@getpaseo/protocol/agent-background-work";
import { ChevronDown, ChevronRight, Eye, SquareTerminal, Workflow } from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { CardDisclosure } from "@/agent-stream/card-disclosure";
import {
  CardTriageStrip,
  type CardHeaderSummary,
  type CardTriagePill,
} from "@/agent-stream/card-triage-strip";
import { useBandChangeTints } from "@/card-list/band-change";
import { CardRowTint } from "@/card-list/row-tint";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { TaskCard, TaskCardActions, TaskCardHeader, TaskCardInfo } from "@/agent-stream/task-card";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { TaskCardRow, TaskCardRowIcon } from "@/agent-stream/task-card-row";
import { taskCardStyles } from "@/agent-stream/task-card-styles";
import { useCardDisclosure } from "@/agent-stream/use-card-disclosure";
import { StatusIcon } from "@/components/status-icon";
import { ComposerTrackRow } from "@/composer/tracks";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { useSessionStore } from "@/stores/session-store";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import type { Theme } from "@/styles/theme";
import { formatDuration } from "@/utils/duration";
import {
  backgroundWorkBand,
  backgroundWorkKind,
  backgroundWorkStatus,
  backgroundWorkStatusBucket,
  countRunningBackgroundWork,
  foldsEndedBackgroundWork,
  groupBackgroundWork,
  type BackgroundWorkKind,
} from "./model";

const KIND_ICONS = {
  command: withUnistyles(SquareTerminal),
  monitor: withUnistyles(Eye),
  other: withUnistyles(Workflow),
} satisfies Record<BackgroundWorkKind, unknown>;
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
/** Elapsed times read in whole minutes once past the first, so a slow tick is enough. */
const CLOCK_TICK_MS = 10_000;

/**
 * Commands and monitors the agent left running after its turn ended. Shown only while the
 * provider reports any, so a thread that never backgrounds work never sees the card.
 */
export function BackgroundWorkCard({ serverId, agentId }: { serverId: string; agentId: string }) {
  const { supported, items } = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
      return {
        // COMPAT(agentBackgroundWork): older daemons never send the list.
        supported: session?.serverInfo?.features?.agentBackgroundWork === true,
        items: agent?.backgroundWork,
      };
    }),
  );
  if (!supported || !items?.length) return null;
  return <BackgroundWorkContent items={items} />;
}

function useClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function BackgroundWorkContent({ items }: { items: AgentBackgroundWorkItem[] }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useCardDisclosure("backgroundWork");
  const toggle = useCallback(() => setExpanded((value) => !value), [setExpanded]);
  // A hidden thread is not watched: on web it is frozen, so its moves are not tinted on return.
  const panelActive = useRetainedPanelActive();
  const list = useBackgroundWorkList(items, expanded && panelActive);
  const running = countRunningBackgroundWork(items);
  const failed = list.groups.needsYou.length;
  const now = useClock(expanded && running > 0);
  const title = t("backgroundWork.title");
  const summary = useMemo<CardHeaderSummary>(() => {
    const pills: CardTriagePill[] = [];
    const parts: string[] = [];
    if (failed > 0) {
      pills.push({
        tone: "failed",
        mark: "failed",
        label: String(failed),
        accessibilityLabel: `${failed} failed`,
        testID: "background-work-failed-count",
      });
      parts.push(`${failed} failed`);
    }
    if (running > 0) {
      const runningLabel = t("backgroundWork.runningCount", { count: running });
      pills.push({
        tone: "running",
        mark: "running",
        label: String(running),
        accessibilityLabel: runningLabel,
        testID: "background-work-running-count",
      });
      parts.push(runningLabel);
    }
    if (pills.length === 0) {
      pills.push({
        tone: "quiet",
        mark: null,
        label: String(items.length),
        accessibilityLabel: `${items.length} ${title}`,
        testID: "background-work-count",
      });
      parts.push(`${items.length} ${title}`);
    }
    return {
      pills,
      accessibilityLabel: parts.join(", "),
    };
  }, [failed, items.length, running, t, title]);
  const triage = useMemo(
    () => <CardTriageStrip summary={summary} testID="background-work-triage" />,
    [summary],
  );
  return (
    <TaskCard flushBody testID="background-work-card" bodyVisible={expanded}>
      <TaskCardHeader>
        <CardDisclosure
          icon={HEADING_ICON}
          title={title}
          expanded={expanded}
          onPress={toggle}
          triage={triage}
          testID="background-work-toggle"
        />
        <TaskCardActions>
          <TaskCardInfo label={t("settings.groupInfo", { title })} testID="background-work-info">
            {t("backgroundWork.info")}
          </TaskCardInfo>
        </TaskCardActions>
      </TaskCardHeader>
      {expanded ? <BackgroundWorkRows list={list} now={now} /> : null}
    </TaskCard>
  );
}

/**
 * The rows in the order every card list uses, with ended rows folded behind one line while
 * something above them still matters. A row that moves to another group while visible is tinted
 * for a moment; one that moves out of sight into the fold tints the fold line instead.
 */
function useBackgroundWorkList(items: readonly AgentBackgroundWorkItem[], visible: boolean) {
  const groups = useMemo(() => groupBackgroundWork(items), [items]);
  const folds = foldsEndedBackgroundWork(groups);
  const [endedOpen, setEndedOpen] = useState(false);
  const toggleEnded = useCallback(() => setEndedOpen((value) => !value), []);
  const bands = useMemo(
    () => new Map(items.map((item) => [item.id, backgroundWorkBand(item)])),
    [items],
  );
  const tints = useBandChangeTints(bands, visible);
  let foldTintId: number | null = null;
  if (folds && !endedOpen) {
    for (const item of groups.ended) {
      const move = tints.get(item.id);
      if (move !== undefined && (foldTintId === null || move > foldTintId)) foldTintId = move;
    }
  }
  return { groups, folds, endedOpen, toggleEnded, tints, foldTintId };
}

function BackgroundWorkRows({
  list,
  now,
}: {
  list: ReturnType<typeof useBackgroundWorkList>;
  now: number;
}) {
  const { t } = useTranslation();
  const { groups, folds, endedOpen, toggleEnded, tints, foldTintId } = list;
  const renderRow = (item: AgentBackgroundWorkItem) => (
    <BackgroundWorkRow key={item.id} item={item} now={now} tintId={tints.get(item.id) ?? null} />
  );
  const newest = groups.ended[0];
  const newestTitle = newest
    ? (newest.title ?? newest.detail ?? t(`backgroundWork.kind.${backgroundWorkKind(newest)}`))
    : null;
  return (
    <View>
      {groups.needsYou.map(renderRow)}
      {groups.running.map(renderRow)}
      {folds ? (
        <EndedFoldRow
          count={groups.ended.length}
          newestTitle={newestTitle}
          tintId={foldTintId}
          expanded={endedOpen}
          onPress={toggleEnded}
        />
      ) : null}
      {!folds || endedOpen ? groups.ended.map(renderRow) : null}
    </View>
  );
}

/** The line ended rows fold behind. It is a row on the same rail and opens them in place. */
function EndedFoldRow({
  count,
  newestTitle,
  tintId,
  expanded,
  onPress,
}: {
  count: number;
  /** The row that ended last, so the folded line says what just ended. */
  newestTitle: string | null;
  tintId: number | null;
  expanded: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const countLabel = t("backgroundWork.endedCount", { count });
  const label = newestTitle ? `${countLabel} · ${newestTitle}` : countLabel;
  const Chevron = expanded ? ThemedChevronDown : ThemedChevronRight;
  return (
    <ComposerTrackRow
      inline
      accessibilityLabel={label}
      expanded={expanded}
      closeOnSelect={false}
      testID="background-work-ended-fold"
      onPress={onPress}
    >
      {tintId !== null ? <CardRowTint key={tintId} bucket="done" /> : null}
      <TaskCardRowIcon>
        <Chevron size={14} uniProps={mutedIcon} />
      </TaskCardRowIcon>
      <Text style={[taskCardStyles.rowText, styles.foldLabel]} numberOfLines={1}>
        {label}
      </Text>
    </ComposerTrackRow>
  );
}

const BackgroundWorkRow = memo(function BackgroundWorkRow({
  item,
  now,
  tintId,
}: {
  item: AgentBackgroundWorkItem;
  now: number;
  /** Move number for a row that just changed group, so a second move restarts its wash. */
  tintId: number | null;
}) {
  const { t } = useTranslation();
  const kind = backgroundWorkKind(item);
  const status = backgroundWorkStatus(item);
  const Icon = KIND_ICONS[kind];
  const kindLabel = t(`backgroundWork.kind.${kind}`);
  const statusLabel = t(`backgroundWork.status.${status}`);
  const title = item.title ?? item.detail ?? kindLabel;
  const elapsed =
    status === "running"
      ? formatElapsed(Math.max(0, now - Date.parse(item.startedAt)))
      : statusLabel;
  // The explanation says what the row is, what will happen next and what the command was, so
  // none of it has to be printed on a one-line row.
  const explanation = [
    t(`backgroundWork.explain.${status === "running" ? `${kind}Running` : status}`),
    item.summary,
  ]
    .filter(Boolean)
    .join("\n\n");
  return (
    <TaskCardRow testID={`background-work-row-${item.id}`}>
      {tintId !== null ? (
        <CardRowTint key={tintId} bucket={backgroundWorkStatusBucket(status)} />
      ) : null}
      <Tooltip delayDuration={250} enabledOnDesktop enabledOnMobile>
        <TooltipTrigger
          accessibilityRole="button"
          style={styles.main}
          accessibilityLabel={`${title}, ${kindLabel}, ${statusLabel}`}
          testID={`background-work-details-${item.id}`}
        >
          <TaskCardRowIcon testID={`background-work-icon-${item.id}`}>
            <StatusIcon
              statusBucket={backgroundWorkStatusBucket(status)}
              size={14}
              backdrop="surfaceSidebar"
            >
              <Icon size={14} uniProps={mutedIcon} />
            </StatusIcon>
          </TaskCardRowIcon>
          <Text style={[taskCardStyles.rowText, styles.title]} numberOfLines={1}>
            {title}
          </Text>
        </TooltipTrigger>
        <TooltipContent maxWidth={440} testID={`background-work-tooltip-${item.id}`}>
          <TooltipText label={`${kindLabel} · ${statusLabel}`} description={explanation} />
          {/* Marked as a code surface so the interface font, which draws `--` as a dash, stays off. */}
          {item.detail ? (
            <Text dataSet={CODE_SURFACE_DATASET} style={styles.command} numberOfLines={6}>
              {item.detail}
            </Text>
          ) : null}
        </TooltipContent>
      </Tooltip>
      <Text style={styles.trailing} numberOfLines={1} testID={`background-work-status-${item.id}`}>
        {elapsed}
      </Text>
    </TaskCardRow>
  );
});

/** Whole minutes past the first, so a ten-second tick never shows a stale seconds figure. */
function formatElapsed(durationMs: number): string {
  return durationMs < 60_000
    ? formatDuration(durationMs)
    : formatDuration(Math.floor(durationMs / 60_000) * 60_000);
}

const styles = StyleSheet.create((theme) => ({
  // Icon and title together open the explanation, so they share one flexible column.
  main: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "auto",
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  title: { flexGrow: 1, flexShrink: 1, flexBasis: "auto", minWidth: 0 },
  foldLabel: { flexGrow: 1, flexShrink: 1, minWidth: 0, color: theme.colors.foregroundMuted },
  command: {
    marginTop: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    // A command is read character by character: `--port` must not be joined into a dash.
    fontVariant: ["no-common-ligatures", "no-contextual"],
    textAlign: "center",
  },
  trailing: {
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
}));

const HEADING_ICON = <TaskCardIcon kind="backgroundWork" />;
