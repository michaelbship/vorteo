import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { settingsStyles } from "@/styles/settings";
import type { RunFailure, RunProject, RunSummary } from "@/components/import-conversations/model";
import {
  ProgressBar,
  StepHeading,
  ThemedCheck,
  ThemedChevronRight,
} from "@/components/import-conversations/parts";
import { mutedSmallIcon, styles, successColor } from "@/components/import-conversations/styles";

/** Each conversation on its own line, its reason below: a long Host error never hides whose it is. */
function ResultList({ items, kind }: { items: ReadonlyArray<RunFailure>; kind: string }) {
  return (
    <View style={styles.resultList}>
      {items.map((item) => (
        <View key={item.key} testID={`import-conversations-${kind}-${item.key}`}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {item.title}
          </Text>
          <Text style={styles.resultReason} numberOfLines={3}>
            {item.reason}
          </Text>
        </View>
      ))}
    </View>
  );
}

function RunProjectRow({
  project,
  onOpen,
}: {
  project: RunProject;
  onOpen: (project: RunProject) => void;
}) {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onOpen(project), [onOpen, project]);
  return (
    <PressHighlight
      accessibilityRole="button"
      onPress={handlePress}
      style={[settingsStyles.card, styles.projectRow, styles.cardHoverable]}
      testID={`import-conversations-open-project-${project.name}`}
    >
      <View style={styles.cardHeadText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {project.name}
        </Text>
        {project.count > 0 ? (
          <Text style={styles.cardSubtitle}>
            {t("importConversations.run.newThreads", { count: project.count })}
          </Text>
        ) : null}
        {project.unconfirmed > 0 ? (
          <Text style={styles.cardSubtitle}>
            {t("importConversations.run.notConfirmedThreads", { count: project.unconfirmed })}
          </Text>
        ) : null}
      </View>
      <ThemedChevronRight uniProps={mutedSmallIcon} />
    </PressHighlight>
  );
}

export function RunStep({
  total,
  done,
  running,
  summary,
  connected,
  openFailed,
  onRetryFailed,
  onOpenProject,
}: {
  /** Of the current attempt. */
  total: number;
  done: number;
  running: boolean;
  summary: RunSummary;
  /** Try again waits for the Host to be reachable. */
  connected: boolean;
  openFailed: boolean;
  onRetryFailed: () => void;
  onOpenProject: (project: RunProject) => void;
}) {
  const { t } = useTranslation();
  const failureList = useMemo(
    () => <ResultList items={summary.failures} kind="failed" />,
    [summary.failures],
  );
  const unconfirmedList = useMemo(
    () => <ResultList items={summary.unconfirmed} kind="unconfirmed" />,
    [summary.unconfirmed],
  );
  if (running) {
    return (
      <>
        <StepHeading
          title={t("importConversations.run.title")}
          lead={t("importConversations.run.lead")}
        />
        <ProgressBar done={done} total={total} />
        <Text style={styles.lead} testID="import-conversations-progress">
          {t("importConversations.run.progress", { done, total })}
        </Text>
      </>
    );
  }
  return (
    <>
      <View style={styles.doneHero}>
        <View style={styles.doneRing}>
          <ThemedCheck size={28} strokeWidth={2.5} uniProps={successColor} />
        </View>
        <Text style={[styles.title, styles.centered]} testID="import-conversations-done-title">
          {summary.verified > 0
            ? t("importConversations.run.doneTitle", { count: summary.verified })
            : t("importConversations.run.doneTitleNone")}
        </Text>
        {summary.verified > 0 ? (
          <Text style={[styles.lead, styles.centered]}>
            {t("importConversations.run.doneLead")}
          </Text>
        ) : null}
      </View>
      {summary.failures.length > 0 ? (
        <>
          <Alert
            variant="error"
            title={t("importConversations.run.failed", { count: summary.failures.length })}
            description={failureList}
            testID="import-conversations-failures"
          />
          <Button
            variant="outline"
            disabled={!connected}
            onPress={onRetryFailed}
            testID="import-conversations-retry-failed"
          >
            {t("importConversations.actions.tryAgain", { count: summary.failures.length })}
          </Button>
          {!connected ? (
            <Text style={styles.footnote} testID="import-conversations-offline">
              {t("importConversations.run.offline")}
            </Text>
          ) : null}
        </>
      ) : null}
      {summary.unconfirmed.length > 0 ? (
        <Alert
          variant="warning"
          title={t("importConversations.run.unconfirmed", { count: summary.unconfirmed.length })}
          description={unconfirmedList}
          testID="import-conversations-unconfirmed"
        />
      ) : null}
      {summary.changed > 0 ? (
        <Text style={styles.footnote} testID="import-conversations-skipped">
          {t("importConversations.run.skipped", { count: summary.changed })}
        </Text>
      ) : null}
      {summary.stopped > 0 ? (
        <Text style={styles.footnote} testID="import-conversations-stopped">
          {t("importConversations.run.stopped", { count: summary.stopped })}
        </Text>
      ) : null}
      {summary.missing > 0 ? (
        <Text style={styles.footnote} testID="import-conversations-missing">
          {t("importConversations.run.missing", { count: summary.missing })}
        </Text>
      ) : null}
      {summary.projects.length > 0 ? (
        <>
          <Text style={styles.sectionLabel}>{t("importConversations.run.openProject")}</Text>
          {openFailed ? (
            <Text style={styles.errorText} testID="import-conversations-open-failed">
              {t("importConversations.run.openFailed")}
            </Text>
          ) : null}
          {summary.projects.map((project) => (
            <RunProjectRow key={project.key} project={project} onOpen={onOpenProject} />
          ))}
        </>
      ) : null}
    </>
  );
}
