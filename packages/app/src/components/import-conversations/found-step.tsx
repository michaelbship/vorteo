import { useCallback } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import type {
  FoundStatus,
  LeftOutCounts,
  ProgramCount,
  ProviderErrorRow,
} from "@/components/import-conversations/model";
import {
  StepHeading,
  ThemedProviderGlyph,
  ThemedServer,
  ThemedSpinner,
} from "@/components/import-conversations/parts";
import { mutedColor, styles } from "@/components/import-conversations/styles";

function ProgramRows({
  programs,
  serverId,
}: {
  programs: ReadonlyArray<ProgramCount>;
  serverId: string | null;
}) {
  const { t } = useTranslation();
  return programs.map((program) => (
    <View key={program.provider} style={styles.programRow}>
      <ThemedProviderGlyph
        provider={program.provider}
        serverId={serverId}
        size={14}
        uniProps={mutedColor}
      />
      <Text style={styles.programLabel} numberOfLines={1}>
        {program.label}
      </Text>
      <Text
        style={styles.programCount}
        testID={`import-conversations-program-count-${program.provider}`}
      >
        {program.hasMore
          ? t("importConversations.count.conversationsOrMore", { count: program.count })
          : t("importConversations.count.conversations", { count: program.count })}
      </Text>
    </View>
  ));
}

function ProviderErrorRowView({ row, onRetry }: { row: ProviderErrorRow; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.errorRow}>
      <Text style={styles.errorText}>
        {t("importConversations.status.failedProvider", { provider: row.label })}
      </Text>
      <Button
        variant="ghost"
        size="sm"
        onPress={onRetry}
        testID={`import-conversations-retry-${row.provider}`}
      >
        {t("common.actions.retry")}
      </Button>
    </View>
  );
}

const STATUS_KEYS: Partial<Record<FoundStatus, string>> = {
  "connect-host": "importConversations.status.connectHost",
  offline: "importConversations.offline",
  "nothing-found": "importConversations.found.nothingFound",
};

function FoundStatusLine({ status, onRetry }: { status: FoundStatus; onRetry: () => void }) {
  const { t } = useTranslation();
  if (status === "loading") {
    return (
      <View style={styles.statusRow}>
        <ThemedSpinner uniProps={mutedColor} />
        <Text style={styles.statusText}>{t("importConversations.status.loading")}</Text>
      </View>
    );
  }
  if (status === "failed") {
    return (
      <View style={styles.errorRow} testID="import-conversations-status">
        <Text style={styles.errorText}>{t("importConversations.status.failed")}</Text>
        <Button
          variant="ghost"
          size="sm"
          onPress={onRetry}
          testID="import-conversations-retry-find"
        >
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  }
  const key = STATUS_KEYS[status];
  if (!key) return null;
  return (
    <Text style={styles.statusText} testID="import-conversations-status">
      {t(key)}
    </Text>
  );
}

/** One line naming what Choose will leave out, so nobody wonders where a conversation went. */
export function LeftOutNote({ counts }: { counts: LeftOutCounts }) {
  const { t } = useTranslation();
  const parts = [
    counts.inVorteo > 0
      ? t("importConversations.leftOut.inVorteo", { count: counts.inVorteo })
      : null,
    counts.archived > 0
      ? t("importConversations.leftOut.archived", { count: counts.archived })
      : null,
    counts.inUse > 0 ? t("importConversations.leftOut.inUse", { count: counts.inUse }) : null,
    counts.folderMissing > 0
      ? t("importConversations.leftOut.folderMissing", { count: counts.folderMissing })
      : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  return (
    <Text style={styles.footnote} testID="import-conversations-left-out">
      {t("importConversations.leftOut.summary", { parts: parts.join("; ") })}
    </Text>
  );
}

export function FoundStep({
  serverId,
  status,
  hostLabel,
  nameHost,
  programs,
  leftOut,
  errorRows,
  onRetry,
  onOtherComputer,
}: {
  serverId: string | null;
  status: FoundStatus;
  hostLabel: string;
  /** More than one host is connected, so the card says which one it looked on. */
  nameHost: boolean;
  programs: ReadonlyArray<ProgramCount>;
  leftOut: LeftOutCounts;
  errorRows: ReadonlyArray<ProviderErrorRow>;
  onRetry: () => void;
  onOtherComputer: () => void;
}) {
  const { t } = useTranslation();
  const handleRetry = useCallback(() => onRetry(), [onRetry]);
  return (
    <>
      <StepHeading
        title={
          programs.length > 0
            ? t("importConversations.found.title")
            : t("importConversations.found.titlePending")
        }
        lead={t("importConversations.found.lead")}
      />
      <View style={[settingsStyles.card, styles.cardOn]} testID="import-conversations-found-card">
        <View style={styles.cardHead}>
          <View style={styles.glyph}>
            <ThemedServer size={18} uniProps={mutedColor} />
          </View>
          <View style={styles.cardHeadText}>
            <Text style={styles.cardTitle}>{t("importConversations.found.serverTitle")}</Text>
            <Text style={styles.cardSubtitle} numberOfLines={1} testID="import-conversations-scope">
              {nameHost ? hostLabel : t("importConversations.found.serverSubtitle")}
            </Text>
          </View>
        </View>
        <View style={styles.inset}>
          <ProgramRows programs={programs} serverId={serverId} />
          <FoundStatusLine status={status} onRetry={handleRetry} />
          {errorRows.length > 0 ? (
            <View testID="import-conversations-provider-errors">
              {errorRows.map((row) => (
                <ProviderErrorRowView key={row.provider} row={row} onRetry={handleRetry} />
              ))}
            </View>
          ) : null}
        </View>
      </View>
      <LeftOutNote counts={leftOut} />
      <Button
        variant="ghost"
        onPress={onOtherComputer}
        style={styles.linkButton}
        testID="import-conversations-other-computer"
      >
        {t("importConversations.found.otherComputer")}
      </Button>
    </>
  );
}

/** Slice 2 reads a folder on the computer you are holding; until then this says so. */
export function OtherComputer() {
  const { t } = useTranslation();
  return (
    <View style={styles.knowList}>
      <Text style={styles.knowLine}>{t("importConversations.otherComputer.body")}</Text>
    </View>
  );
}
