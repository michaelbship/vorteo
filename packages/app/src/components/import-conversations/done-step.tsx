import { useCallback } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { settingsStyles } from "@/styles/settings";
import type { RunFailure, RunProject, RunSummary } from "@/components/import-conversations/model";
import {
  ProgressBar,
  StepHeading,
  ThemedCheck,
  ThemedChevronRight,
  ThemedTriangleAlert,
} from "@/components/import-conversations/parts";
import {
  dangerColor,
  mutedColor,
  styles,
  successColor,
  warningColor,
} from "@/components/import-conversations/styles";

function ResultList({ items, kind }: { items: ReadonlyArray<RunFailure>; kind: string }) {
  return items.map((item) => (
    <Text
      key={item.key}
      style={styles.failedLine}
      // A Host error can carry a long path; three lines keep the list readable on a phone.
      numberOfLines={3}
      testID={`import-conversations-${kind}-${item.key}`}
    >
      <Text style={styles.failedTitle}>{item.title}</Text>
      {`: ${item.reason}`}
    </Text>
  ));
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
        <Text style={styles.cardTitle} numberOfLines={1}>
          {project.name}
        </Text>
        <Text style={styles.cardSubtitle}>
          {t("importConversations.run.newThreads", { count: project.count })}
        </Text>
      </View>
      <ThemedChevronRight size={18} uniProps={mutedColor} />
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
          <View style={[styles.note, styles.noteDanger]} testID="import-conversations-failures">
            <ThemedTriangleAlert size={18} uniProps={dangerColor} />
            <View style={styles.cardHeadText}>
              <Text style={styles.failedTitle}>
                {t("importConversations.run.failed", { count: summary.failures.length })}
              </Text>
              <ResultList items={summary.failures} kind="failed" />
            </View>
          </View>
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
        <View style={[styles.note, styles.noteWarning]} testID="import-conversations-unconfirmed">
          <ThemedTriangleAlert size={18} uniProps={warningColor} />
          <View style={styles.cardHeadText}>
            <Text style={styles.failedTitle}>
              {t("importConversations.run.unconfirmed", { count: summary.unconfirmed.length })}
            </Text>
            <ResultList items={summary.unconfirmed} kind="unconfirmed" />
          </View>
        </View>
      ) : null}
      {summary.changed > 0 ? (
        <Text style={styles.footnote} testID="import-conversations-skipped">
          {t("importConversations.run.skipped", { count: summary.changed })}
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
