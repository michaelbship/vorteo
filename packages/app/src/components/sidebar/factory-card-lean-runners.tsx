import { useCallback } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { CircleAlert } from "lucide-react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { isNative } from "@/constants/platform";
import type { LeanRunner, LeanRunnerGroup } from "@/screens/factory/lean/lean-model";
import { LIST_ROW_HEIGHT, LIST_ROW_TOUCH_HEIGHT } from "@/styles/list-row-metrics";
import { hoverStyle } from "@/styles/hover";
import type { Theme } from "@/styles/theme";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { useVortonTouch } from "@/vorton-touch";
import { FactoryGroup } from "./factory-group";
import { sidebarIndentStyle } from "./indent";

const ThemedCircleAlert = withUnistyles(CircleAlert);
const dangerColor = (theme: Theme) => ({ color: theme.colors.statusDanger });

export function FactoryNeedsYou({
  summary,
  level,
  onPress,
}: {
  summary: string | undefined;
  level: number;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const touch = useVortonTouch() || isNative;
  if (!summary) return null;
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={t("sidebar.factoryCard.needsYouOpen", { summary })}
      onPress={onPress}
      style={[styles.row, sidebarIndentStyle(level), touch && styles.rowTouch, styles.rowHoverable]}
      highlightStyle={styles.rowPressed}
      testID="factory-card-needs-you"
    >
      <View style={styles.summary}>
        <View style={styles.activity}>
          <ThemedCircleAlert size={14} uniProps={dangerColor} />
        </View>
        <Text style={styles.number}>{t("sidebar.factoryCard.needsYou")}</Text>
        <Text style={styles.title} numberOfLines={1}>
          {summary}
        </Text>
      </View>
    </PressHighlight>
  );
}

export function FactoryLeanRunners({
  groupKey,
  groups,
  level,
  onBeforeNavigate,
}: {
  groupKey: string;
  groups: readonly LeanRunnerGroup[];
  level: number;
  onBeforeNavigate?: () => void;
}) {
  const { t } = useTranslation();
  if (!groups.length) return null;
  return (
    <FactoryGroup
      groupKey={groupKey}
      title={t("sidebar.factoryCard.runners")}
      count={groups.length}
      level={level}
      testID="factory-card-runners"
    >
      {groups.map(({ issue, title, runners }) => (
        <FactoryGroup
          key={issue}
          groupKey={`${groupKey}:issue:${issue}`}
          title={t("sidebar.factoryCard.issue", { number: issue, title })}
          count={runners.length}
          level={level + 1}
          testID={`factory-card-issue-runners-${issue}`}
        >
          {runners.map((runner) => (
            <LeanRunnerRow
              key={runner.agentId}
              runner={runner}
              level={level + 2}
              onBeforeNavigate={onBeforeNavigate}
            />
          ))}
        </FactoryGroup>
      ))}
    </FactoryGroup>
  );
}

function LeanRunnerRow({
  runner,
  level,
  onBeforeNavigate,
}: {
  runner: LeanRunner;
  level: number;
  onBeforeNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const touch = useVortonTouch() || isNative;
  const label = t(`sidebar.factoryCard.leanRoles.${runner.role}`);
  const open = useCallback(() => {
    if (!runner.serverId) return;
    onBeforeNavigate?.();
    navigateToAgent({ serverId: runner.serverId, agentId: runner.agentId });
  }, [runner.agentId, runner.serverId, onBeforeNavigate]);
  return (
    <PressHighlight
      accessibilityRole={runner.serverId ? "button" : undefined}
      accessibilityLabel={runner.machine ? `${label}, ${runner.machine}` : label}
      onPress={open}
      disabled={!runner.serverId}
      style={[styles.row, sidebarIndentStyle(level), touch && styles.rowTouch, styles.rowHoverable]}
      highlightStyle={styles.rowPressed}
      testID={`factory-card-lean-runner-${runner.agentId}`}
    >
      <View style={styles.summary}>
        <Text style={styles.title} numberOfLines={1}>
          {label}
        </Text>
        {runner.machine ? (
          <Text style={styles.tag} numberOfLines={1}>
            {runner.machine}
          </Text>
        ) : null}
      </View>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    minHeight: LIST_ROW_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingRight: theme.spacing[2],
    borderRadius: theme.borderRadius.sm,
  },
  rowTouch: { minHeight: LIST_ROW_TOUCH_HEIGHT },
  rowHoverable: hoverStyle({ backgroundColor: theme.colors.surfaceSidebarHover }),
  rowPressed: { backgroundColor: theme.colors.surface2 },
  summary: { flex: 1, flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  activity: { width: 16, alignItems: "center" },
  number: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, fontWeight: "600" },
  title: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  tag: { maxWidth: "45%", color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
