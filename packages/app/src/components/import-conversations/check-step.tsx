import { type ReactNode, useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StatusBadge } from "@/components/ui/status-badge";
import { settingsStyles } from "@/styles/settings";
import type {
  ImportPlan,
  ProgramCount,
  ProjectChange,
} from "@/components/import-conversations/model";
import {
  StepHeading,
  ThemedArrowRight,
  ThemedProviderGlyph,
  ThemedShieldCheck,
  ThemedTriangleAlert,
  Tick,
} from "@/components/import-conversations/parts";
import {
  mutedColor,
  styles,
  successColor,
  warningColor,
} from "@/components/import-conversations/styles";

/** More squares than this stop telling a count and start being a texture. */
const METER_SQUARE_LIMIT = 24;

function Meter({ existing, added }: { existing: number; added: number }) {
  const shownAdded = Math.min(added, METER_SQUARE_LIMIT);
  const shownExisting = Math.min(existing, METER_SQUARE_LIMIT - shownAdded);
  const squares = [
    ...Array.from({ length: shownExisting }, (_unused, index) => `old-${index}`),
    ...Array.from({ length: shownAdded }, (_unused, index) => `new-${index}`),
  ];
  if (squares.length === 0) return null;
  return (
    <View style={styles.meter} aria-hidden importantForAccessibility="no-hide-descendants">
      {squares.map((square) => (
        <View
          key={square}
          style={[styles.meterSquare, square.startsWith("new") && styles.meterSquareNew]}
        />
      ))}
    </View>
  );
}

type PictureSide = "now" | "after" | "both";

function ProjectCount({ change, side }: { change: ProjectChange; side: PictureSide }) {
  const existing = change.existing;
  if (side === "now") return <Text style={styles.lineValue}>{existing}</Text>;
  if (side === "after") {
    return (
      <Text style={styles.lineValue}>
        {existing + change.added}
        {change.added > 0 ? <Text style={styles.lineAdded}> +{change.added}</Text> : null}
      </Text>
    );
  }
  return (
    <View style={styles.lineArrowed}>
      <Text style={styles.lineValue}>{existing}</Text>
      <ThemedArrowRight size={14} uniProps={mutedColor} />
      <Text style={styles.lineValue}>{existing + change.added}</Text>
    </View>
  );
}

function ProjectLine({ change, side }: { change: ProjectChange; side: PictureSide }) {
  const { t } = useTranslation();
  return (
    <View testID={`import-conversations-change-${change.name}`}>
      <View style={styles.line}>
        <View style={styles.lineName}>
          <Text style={styles.lineLabel} numberOfLines={1}>
            {change.name}
          </Text>
          {change.isNewProject && side !== "now" ? (
            <StatusBadge
              label={t("importConversations.check.newProject")}
              variant="success"
              size="xs"
            />
          ) : null}
        </View>
        <ProjectCount change={change} side={side} />
      </View>
      <Meter existing={change.existing} added={side === "now" ? 0 : change.added} />
    </View>
  );
}

function PictureBox({
  title,
  badge,
  children,
}: {
  title: string;
  badge?: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.box}>
      <View style={styles.boxHead}>
        <Text style={styles.boxTitle}>{title}</Text>
        {badge ? <StatusBadge label={badge} variant="success" size="xs" /> : null}
      </View>
      {children}
    </View>
  );
}

function OldConversationsBox({
  programs,
  serverId,
  unchanged,
}: {
  programs: ReadonlyArray<ProgramCount>;
  serverId: string | null;
  unchanged: boolean;
}) {
  const { t } = useTranslation();
  return (
    <PictureBox
      title={t("importConversations.check.oldConversations")}
      badge={unchanged ? t("importConversations.check.unchanged") : undefined}
    >
      {programs.map((program) => (
        <View key={program.provider} style={styles.line}>
          <View style={styles.lineName}>
            <ThemedProviderGlyph
              provider={program.provider}
              serverId={serverId}
              size={12}
              uniProps={mutedColor}
            />
            <Text style={styles.lineLabel}>{program.label}</Text>
          </View>
          <Text style={styles.lineValue}>
            {program.count}
            {program.hasMore ? "+" : ""}
          </Text>
        </View>
      ))}
    </PictureBox>
  );
}

function VorteoBox({ plan, side }: { plan: ImportPlan; side: PictureSide }) {
  const { t } = useTranslation();
  // A project that does not exist yet has no "now".
  const changing =
    side === "now" ? plan.changes.filter((change) => !change.isNewProject) : plan.changes;
  return (
    <PictureBox
      title={t("importConversations.check.vorteo")}
      badge={
        side === "now"
          ? undefined
          : t("importConversations.check.newCount", { count: plan.conversationCount })
      }
    >
      {changing.map((change) => (
        <ProjectLine key={change.key} change={change} side={side} />
      ))}
      {plan.unchangedCount > 0 ? (
        <Text style={styles.sameLine} testID="import-conversations-unchanged-projects">
          {t("importConversations.check.othersSame", { count: plan.unchangedCount })}
        </Text>
      ) : null}
    </PictureBox>
  );
}

function Pane({
  title,
  nextTitle,
  children,
}: {
  title: string;
  /** Set when one pane stands for both states, read as "title → nextTitle". */
  nextTitle?: string;
  children: ReactNode;
}) {
  return (
    <View style={[settingsStyles.card, styles.pane]}>
      <View style={styles.paneLabelRow}>
        <Text style={styles.sectionLabel}>{title}</Text>
        {nextTitle ? <ThemedArrowRight size={14} uniProps={mutedColor} /> : null}
        {nextTitle ? <Text style={styles.sectionLabel}>{nextTitle}</Text> : null}
      </View>
      {children}
    </View>
  );
}

function NowAfterPicture({
  plan,
  programs,
  serverId,
  isCompact,
}: {
  plan: ImportPlan;
  programs: ReadonlyArray<ProgramCount>;
  serverId: string | null;
  isCompact: boolean;
}) {
  const { t } = useTranslation();
  // On a narrow screen the two states share one card, so each project reads "now → after".
  if (isCompact) {
    return (
      <Pane
        title={t("importConversations.check.now")}
        nextTitle={t("importConversations.check.after")}
      >
        <OldConversationsBox programs={programs} serverId={serverId} unchanged />
        <VorteoBox plan={plan} side="both" />
      </Pane>
    );
  }
  return (
    <View style={styles.panes}>
      <Pane title={t("importConversations.check.now")}>
        <OldConversationsBox programs={programs} serverId={serverId} unchanged={false} />
        <VorteoBox plan={plan} side="now" />
      </Pane>
      <View style={styles.panesArrow}>
        <ThemedArrowRight size={20} uniProps={mutedColor} />
      </View>
      <Pane title={t("importConversations.check.after")}>
        <OldConversationsBox programs={programs} serverId={serverId} unchanged />
        <VorteoBox plan={plan} side="after" />
      </Pane>
    </View>
  );
}

function RadioRow({
  label,
  selected,
  onPress,
  testID,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID: string;
}) {
  const accessibilityState = useMemo(() => ({ checked: selected }), [selected]);
  return (
    <PressHighlight
      accessibilityRole="radio"
      accessibilityState={accessibilityState}
      aria-checked={selected}
      onPress={onPress}
      style={[styles.conversationRow, styles.insetHoverable]}
      testID={testID}
    >
      <Tick state={selected ? "all" : "none"} round />
      <Text style={styles.rowTitle}>{label}</Text>
    </PressHighlight>
  );
}

function NoProjectCard({
  names,
  conversationCount,
  leaveOut,
  onDecide,
}: {
  names: ReadonlyArray<string>;
  conversationCount: number;
  leaveOut: boolean;
  onDecide: (leaveOut: boolean) => void;
}) {
  const { t } = useTranslation();
  const handleMake = useCallback(() => onDecide(false), [onDecide]);
  const handleLeaveOut = useCallback(() => onDecide(true), [onDecide]);
  return (
    <View style={settingsStyles.card} role="radiogroup" testID="import-conversations-no-project">
      <View style={styles.cardHead}>
        <View style={styles.glyph}>
          <ThemedTriangleAlert size={18} uniProps={warningColor} />
        </View>
        <View style={styles.cardHeadText}>
          <Text style={styles.cardTitle}>
            {t("importConversations.check.noProject.title", { count: conversationCount })}
          </Text>
          <Text style={styles.cardSubtitle}>
            {t("importConversations.check.noProject.detail", { count: names.length })}
          </Text>
        </View>
      </View>
      <RadioRow
        label={
          names.length === 1
            ? t("importConversations.check.noProject.makeOne", { name: names[0] })
            : t("importConversations.check.noProject.makeMany", {
                count: names.length,
                names: names.join(", "),
              })
        }
        selected={!leaveOut}
        onPress={handleMake}
        testID="import-conversations-make-projects"
      />
      <RadioRow
        label={t("importConversations.check.noProject.leaveOut", { count: conversationCount })}
        selected={leaveOut}
        onPress={handleLeaveOut}
        testID="import-conversations-leave-out"
      />
    </View>
  );
}

export function CheckStep({
  serverId,
  isCompact,
  programs,
  plan,
  leaveOutNewProjects,
  onDecideNewProjects,
  onOpenWhatToKnow,
}: {
  serverId: string | null;
  isCompact: boolean;
  programs: ReadonlyArray<ProgramCount>;
  plan: ImportPlan;
  leaveOutNewProjects: boolean;
  onDecideNewProjects: (leaveOut: boolean) => void;
  onOpenWhatToKnow: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <StepHeading
        title={t("importConversations.check.title")}
        lead={t("importConversations.check.lead")}
      />
      <NowAfterPicture plan={plan} programs={programs} serverId={serverId} isCompact={isCompact} />
      {plan.newProjectNames.length > 0 ? (
        <NoProjectCard
          names={plan.newProjectNames}
          conversationCount={plan.newProjectConversationCount}
          leaveOut={leaveOutNewProjects}
          onDecide={onDecideNewProjects}
        />
      ) : null}
      <View style={[styles.note, styles.noteSuccess]}>
        <ThemedShieldCheck size={18} uniProps={successColor} />
        <Text style={styles.noteText}>{t("importConversations.check.note")}</Text>
      </View>
      <Button
        variant="ghost"
        onPress={onOpenWhatToKnow}
        style={styles.linkButton}
        testID="import-conversations-what-to-know"
      >
        {t("importConversations.check.whatToKnow")}
      </Button>
    </>
  );
}

export function WhatToKnow() {
  const { t } = useTranslation();
  return (
    <View style={styles.knowList}>
      <Text style={styles.knowLine}>{t("importConversations.check.know.where")}</Text>
      <Text style={styles.knowLine}>{t("importConversations.check.know.continuing")}</Text>
      <Text style={styles.knowLine}>{t("importConversations.check.know.account")}</Text>
    </View>
  );
}
