import { router } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { CardTriageStrip, type CardHeaderSummary } from "@/agent-stream/card-triage-strip";
import { TaskCard } from "@/agent-stream/task-card";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { BuildQueueEnvironmentList } from "@/build-queue/card";
import { useBuildQueue } from "@/build-queue/use-build-queue";
import { MenuHeader } from "@/components/headers/menu-header";
import { Button } from "@/components/ui/button";
import { ScrollView } from "@/components/ui/scroll-view";
import { useIsCompactFormFactor } from "@/constants/layout";

const EMPTY_ICON = <TaskCardIcon kind="buildQueue" size={20} />;

/**
 * Full-page `/build-queue` screen, opened from the Build queue card's Full page button. It sits in the
 * primary content canvas beside the Home sidebar on Desktop and fills the screen on Phone. It
 * reads every connected computer's live queue at the open-card cadence and shows the same
 * timelines as the thread card; each job opens the thread that started it.
 */
export function BuildQueueScreen(): ReactElement {
  const isFocused = useIsFocused();
  if (!isFocused) {
    return <View style={styles.container} />;
  }
  return <BuildQueueScreenContent />;
}

function BuildQueueScreenContent(): ReactElement {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const view = useBuildQueue({
    viewerServerId: "",
    viewerAgentId: "",
    active: true,
    expanded: true,
  });
  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, []);

  const runningCount = view?.runningCount ?? 0;
  const waitingCount = view?.waitingCount ?? 0;
  const countsText = t("buildQueue.counts", { running: runningCount, waiting: waitingCount });
  const summary = useMemo<CardHeaderSummary>(
    () => ({
      pills: [
        ...(runningCount > 0
          ? [
              {
                tone: "running" as const,
                mark: "running" as const,
                label: String(runningCount),
                accessibilityLabel: countsText,
                testID: "build-queue-screen-running",
              },
            ]
          : []),
        ...(waitingCount > 0
          ? [
              {
                tone: "waiting" as const,
                mark: null,
                label: String(waitingCount),
                accessibilityLabel: countsText,
                testID: "build-queue-screen-waiting",
              },
            ]
          : []),
      ],
      accessibilityLabel: countsText,
    }),
    [countsText, runningCount, waitingCount],
  );
  const headerRight = useMemo(
    () =>
      runningCount + waitingCount > 0 ? (
        <CardTriageStrip compact={false} summary={summary} testID="build-queue-screen-count" />
      ) : null,
    [runningCount, summary, waitingCount],
  );

  return (
    <View style={styles.container} testID="build-queue-screen">
      <MenuHeader title={t("buildQueue.title")} rightContent={headerRight} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, compact && styles.scrollContentCompact]}
        testID="build-queue-screen-scroll"
      >
        <View style={styles.column}>
          {view ? (
            <TaskCard scrollBody={false} flushBody testID="build-queue-screen-card">
              <BuildQueueEnvironmentList view={view} />
            </TaskCard>
          ) : (
            <View style={styles.empty} testID="build-queue-screen-empty">
              {EMPTY_ICON}
              <Text style={styles.emptyTitle}>{t("buildQueue.emptyTitle")}</Text>
              <Text style={styles.emptyDetail}>{t("buildQueue.emptyDetail")}</Text>
              <Button
                variant="outline"
                size="md"
                onPress={goBack}
                testID="build-queue-screen-go-back"
              >
                {t("buildQueue.goBack")}
              </Button>
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surface0,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    paddingHorizontal: theme.spacing[6],
    paddingVertical: theme.spacing[6],
  },
  scrollContentCompact: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[4],
  },
  column: {
    width: "100%",
    maxWidth: 960,
    alignSelf: "center",
    minWidth: 0,
  },
  empty: {
    alignItems: "center",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[12],
    paddingHorizontal: theme.spacing[4],
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    textAlign: "center",
  },
  emptyDetail: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
    maxWidth: 420,
  },
}));
