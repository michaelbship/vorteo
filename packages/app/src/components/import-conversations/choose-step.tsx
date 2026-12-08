import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { ImportConversationEntry } from "@getpaseo/client/internal/daemon-client";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SearchField } from "@/components/ui/search-field";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { StatusBadge } from "@/components/ui/status-badge";
import { settingsStyles } from "@/styles/settings";
import {
  countImportable,
  countPicked,
  getSessionKey,
  getSessionTitle,
  IMPORT_BATCH_LIMIT,
  isImportable,
  type LeftOutCounts,
  PICK_ROWS_LIMIT,
  type ProjectGroup,
  resolveGroupTick,
  type SelectionMode,
} from "@/components/import-conversations/model";
import { LeftOutNote } from "@/components/import-conversations/found-step";
import {
  ActivityTime,
  StepHeading,
  ThemedChevronDown,
  ThemedChevronRight,
  ThemedProviderGlyph,
  Tick,
} from "@/components/import-conversations/parts";
import { mutedColor, styles } from "@/components/import-conversations/styles";

const STATUS_LABEL_KEYS: Record<string, string> = {
  in_vorteo: "importConversations.choose.status.inVorteo",
  archived_in_vorteo: "importConversations.choose.status.archived",
  in_use: "importConversations.choose.status.inUse",
  folder_missing: "importConversations.choose.status.folderMissing",
};

function ModeCard({
  mode,
  selected,
  disabled = false,
  title,
  detail,
  onSelect,
}: {
  mode: SelectionMode;
  selected: boolean;
  disabled?: boolean;
  title: string;
  detail: string;
  onSelect: (mode: SelectionMode) => void;
}) {
  const handlePress = useCallback(() => onSelect(mode), [mode, onSelect]);
  const accessibilityState = useMemo(() => ({ checked: selected, disabled }), [selected, disabled]);
  return (
    <PressHighlight
      accessibilityRole="radio"
      accessibilityState={accessibilityState}
      aria-checked={selected}
      disabled={disabled}
      onPress={handlePress}
      style={[
        settingsStyles.card,
        styles.modeCard,
        !disabled && styles.cardHoverable,
        selected && styles.cardOn,
        disabled && styles.disabled,
      ]}
      testID={`import-conversations-mode-${mode}`}
    >
      <Tick state={selected ? "all" : "none"} round />
      <View style={styles.cardHeadText}>
        <Text style={styles.cardTitle}>{title}</Text>
        <Text style={styles.cardSubtitle}>{detail}</Text>
      </View>
    </PressHighlight>
  );
}

function ConversationMeta({
  entry,
  serverId,
}: {
  entry: ImportConversationEntry;
  serverId: string | null;
}) {
  return (
    <View style={styles.rowMetaLine}>
      <ThemedProviderGlyph
        provider={entry.programId}
        serverId={serverId}
        size={12}
        uniProps={mutedColor}
      />
      <Text style={styles.rowMeta} numberOfLines={1}>
        {entry.providerLabel}
        {" · "}
        <ActivityTime date={entry.lastActivityAt} />
      </Text>
    </View>
  );
}

function ConversationRow({
  entry,
  serverId,
  picked,
  onToggle,
}: {
  entry: ImportConversationEntry;
  serverId: string | null;
  picked: boolean;
  onToggle: (key: string) => void;
}) {
  const { t } = useTranslation();
  const key = getSessionKey(entry);
  const handlePress = useCallback(() => onToggle(key), [key, onToggle]);
  const accessibilityState = useMemo(() => ({ checked: picked }), [picked]);
  const testID = `import-conversations-session-${entry.providerId}-${entry.providerHandleId}`;
  if (!isImportable(entry)) {
    // Shown so nobody wonders where it went, but never chosen: the Host would leave it out.
    return (
      <View style={[styles.conversationRow, styles.disabled]} testID={testID}>
        <View style={styles.cardHeadText}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {getSessionTitle(entry)}
          </Text>
          <ConversationMeta entry={entry} serverId={serverId} />
        </View>
        <StatusBadge
          label={t(STATUS_LABEL_KEYS[entry.status] ?? "importConversations.choose.status.other")}
          variant="muted"
          size="xs"
        />
      </View>
    );
  }
  return (
    <PressHighlight
      accessibilityRole="checkbox"
      accessibilityState={accessibilityState}
      aria-checked={picked}
      onPress={handlePress}
      style={[styles.conversationRow, styles.insetHoverable]}
      testID={testID}
    >
      <Tick state={picked ? "all" : "none"} />
      <View style={styles.cardHeadText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {getSessionTitle(entry)}
        </Text>
        <ConversationMeta entry={entry} serverId={serverId} />
      </View>
    </PressHighlight>
  );
}

function ProjectPickCard({
  group,
  serverId,
  pickedKeys,
  open,
  rowLimit,
  onToggleOpen,
  onToggleGroup,
  onToggleEntry,
}: {
  group: ProjectGroup;
  serverId: string | null;
  pickedKeys: ReadonlySet<string>;
  open: boolean;
  /** How many of the group's conversations to draw; the search narrows the rest. */
  rowLimit: number;
  onToggleOpen: (key: string) => void;
  onToggleGroup: (group: ProjectGroup) => void;
  onToggleEntry: (key: string) => void;
}) {
  const { t } = useTranslation();
  const tick = resolveGroupTick(group, pickedKeys);
  const handleToggleGroup = useCallback(() => onToggleGroup(group), [group, onToggleGroup]);
  const handleToggleOpen = useCallback(() => onToggleOpen(group.key), [group.key, onToggleOpen]);
  const tickState = useMemo(
    () => ({ checked: tick === "some" ? ("mixed" as const) : tick === "all" }),
    [tick],
  );
  const openState = useMemo(() => ({ expanded: open }), [open]);
  const shown = open ? group.entries.slice(0, rowLimit) : [];
  const hidden = open ? group.entries.length - shown.length : 0;
  return (
    <View style={settingsStyles.card} testID={`import-conversations-project-${group.name}`}>
      <View style={styles.projectHead}>
        <PressHighlight
          accessibilityRole="checkbox"
          accessibilityLabel={t("importConversations.choose.selectAllIn", { project: group.name })}
          accessibilityState={tickState}
          aria-checked={tickState.checked}
          onPress={handleToggleGroup}
          style={styles.projectTick}
          testID={`import-conversations-project-tick-${group.name}`}
        >
          <Tick state={tick} />
        </PressHighlight>
        <PressHighlight
          accessibilityRole="button"
          accessibilityState={openState}
          aria-expanded={open}
          onPress={handleToggleOpen}
          style={styles.projectOpen}
          testID={`import-conversations-project-open-${group.name}`}
        >
          <View style={styles.cardHeadText}>
            <Text style={styles.cardTitle} numberOfLines={1}>
              {group.name}
            </Text>
            <Text style={styles.cardSubtitle}>
              {t("importConversations.choose.chosenOf", {
                chosen: countPicked(group, pickedKeys),
                total: countImportable(group),
              })}
            </Text>
          </View>
          {open ? (
            <ThemedChevronDown size={18} uniProps={mutedColor} />
          ) : (
            <ThemedChevronRight size={18} uniProps={mutedColor} />
          )}
        </PressHighlight>
      </View>
      {shown.map((entry) => (
        <ConversationRow
          key={getSessionKey(entry)}
          entry={entry}
          serverId={serverId}
          picked={pickedKeys.has(getSessionKey(entry))}
          onToggle={onToggleEntry}
        />
      ))}
      {hidden > 0 ? (
        <Text style={[styles.footnote, styles.inset]} testID="import-conversations-more-rows">
          {t("importConversations.choose.moreRows", { count: hidden })}
        </Text>
      ) : null}
    </View>
  );
}

export interface ChooseStepProps {
  serverId: string | null;
  mode: SelectionMode;
  onModeChange: (mode: SelectionMode) => void;
  recentCount: number;
  totalCount: number;
  /** An account filled its listing, so "everything" is the newest of what exists. */
  hasMore: boolean;
  /** What Recent or Everything stands for, sorted into projects. */
  chosenGroups: ReadonlyArray<ProjectGroup>;
  chosenCount: number;
  /** Every project to pick from, already narrowed by the search text. */
  pickGroups: ReadonlyArray<ProjectGroup>;
  pickedKeys: ReadonlySet<string>;
  search: string;
  /** True once the search text has settled and narrowed the groups. */
  isSearching: boolean;
  onSearchChange: (value: string) => void;
  openGroupKey: string | null;
  onToggleOpen: (key: string) => void;
  onToggleGroup: (group: ProjectGroup) => void;
  onToggleEntry: (key: string) => void;
  leftOut: LeftOutCounts;
}

function ModeChoice({
  mode,
  onModeChange,
  recentCount,
  totalCount,
  hasMore,
}: Pick<ChooseStepProps, "mode" | "onModeChange" | "recentCount" | "totalCount" | "hasMore">) {
  const { t } = useTranslation();
  const segments = useMemo<SegmentedControlOption<SelectionMode>[]>(
    () => [
      {
        value: "recent",
        label: t("importConversations.choose.recent"),
        disabled: recentCount === 0,
        testID: "import-conversations-mode-recent",
      },
      {
        value: "all",
        label: t("importConversations.choose.everything"),
        testID: "import-conversations-mode-all",
      },
      {
        value: "pick",
        label: t("importConversations.choose.pick"),
        testID: "import-conversations-mode-pick",
      },
    ],
    [recentCount, t],
  );
  // Once the owner is picking, the three cards shrink to one row so the list starts higher.
  if (mode === "pick") {
    return (
      <SegmentedControl
        options={segments}
        value={mode}
        onValueChange={onModeChange}
        accessibilityLabel={t("importConversations.choose.groupLabel")}
      />
    );
  }
  return (
    <View
      style={styles.modeCards}
      role="radiogroup"
      accessibilityLabel={t("importConversations.choose.groupLabel")}
    >
      <ModeCard
        mode="recent"
        selected={mode === "recent"}
        disabled={recentCount === 0}
        title={t("importConversations.choose.recent")}
        detail={t("importConversations.choose.recentDetail", { count: recentCount })}
        onSelect={onModeChange}
      />
      <ModeCard
        mode="all"
        selected={mode === "all"}
        title={t("importConversations.choose.everything")}
        detail={
          hasMore
            ? t("importConversations.choose.everythingNewestDetail", { count: totalCount })
            : t("importConversations.choose.everythingDetail", { count: totalCount })
        }
        onSelect={onModeChange}
      />
      <ModeCard
        mode="pick"
        selected={false}
        title={t("importConversations.choose.pick")}
        detail={t("importConversations.choose.pickDetail")}
        onSelect={onModeChange}
      />
    </View>
  );
}

export function ChooseStep(props: ChooseStepProps) {
  const { t } = useTranslation();
  // A search draws its matches across groups, up to the same row limit in all.
  let rowsLeft = PICK_ROWS_LIMIT;
  return (
    <>
      <StepHeading
        title={t("importConversations.choose.title")}
        lead={t("importConversations.choose.lead")}
      />
      <ModeChoice
        mode={props.mode}
        onModeChange={props.onModeChange}
        recentCount={props.recentCount}
        totalCount={props.totalCount}
        hasMore={props.hasMore}
      />
      {props.mode === "pick" ? (
        <>
          <SearchField
            value={props.search}
            onChangeText={props.onSearchChange}
            placeholder={t("importConversations.choose.searchPlaceholder")}
            accessibilityLabel={t("importConversations.choose.searchLabel")}
            clearAccessibilityLabel={t("importConversations.choose.clearSearch")}
            testID="import-conversations-search"
          />
          {props.pickGroups.map((group) => {
            const open = props.isSearching || props.openGroupKey === group.key;
            const rowLimit = props.isSearching ? Math.max(rowsLeft, 0) : PICK_ROWS_LIMIT;
            if (open) rowsLeft -= Math.min(group.entries.length, rowLimit);
            return (
              <ProjectPickCard
                key={group.key}
                group={group}
                serverId={props.serverId}
                pickedKeys={props.pickedKeys}
                open={open}
                rowLimit={rowLimit}
                onToggleOpen={props.onToggleOpen}
                onToggleGroup={props.onToggleGroup}
                onToggleEntry={props.onToggleEntry}
              />
            );
          })}
          {props.pickGroups.length === 0 ? (
            <Text style={styles.statusText} testID="import-conversations-empty-state">
              {t("importConversations.choose.noMatches")}
            </Text>
          ) : null}
        </>
      ) : (
        <View
          style={[settingsStyles.card, styles.summaryCard]}
          testID="import-conversations-choice-summary"
        >
          <Text style={styles.cardTitle}>
            {t("importConversations.choose.inProjects", {
              conversations: t("importConversations.count.conversations", {
                count: props.chosenCount,
              }),
              projects: t("importConversations.count.projects", {
                count: props.chosenGroups.length,
              }),
            })}
          </Text>
          <Text style={styles.cardSubtitle}>
            {props.chosenGroups.map((group) => group.name).join(" · ")}
          </Text>
        </View>
      )}
      {props.chosenCount > IMPORT_BATCH_LIMIT ? (
        <View style={[styles.note, styles.noteWarning]} testID="import-conversations-too-many">
          <Text style={styles.noteText}>
            {t("importConversations.choose.tooMany", { limit: IMPORT_BATCH_LIMIT })}
          </Text>
        </View>
      ) : null}
      <LeftOutNote counts={props.leftOut} />
    </>
  );
}
