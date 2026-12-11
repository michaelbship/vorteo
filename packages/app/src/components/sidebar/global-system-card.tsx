import { useCallback } from "react";
import { Text, View } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useRouter } from "expo-router";
import { StyleSheet } from "react-native-unistyles";
import { taskCardStyles } from "@/agent-stream/task-card-styles";
import {
  SYSTEM_ATTENTION_ICON,
  useInstallationSystemModel,
  useOpenSystemHealth,
  useSystemAttention,
} from "@/execution-installation/panel";
import { healthCardAnchorId, revealHealthCard } from "@/execution-installation/health-cards";
import {
  InstallationUpdateItem,
  useInstallationUpdate,
} from "@/open-questions/installation-update";
import type { SystemHealthItem } from "@/screens/settings/system/health-model";
import {
  requestSettingsJump,
  SYSTEM_HEALTH_ROUTE,
  type SettingsJumpTarget,
} from "@/screens/settings/settings-jump";
import { GlobalCard } from "./global-card-shell";

/**
 * "System needs attention" as a foldable sidebar section, above Open questions: the waiting
 * Vorteo update in a compact card, a line for each other thing the installation needs, and the
 * way to the System health list. Its badge counts by the rules the button used
 * (useSystemAttention); the open or folded choice is saved per device like the other sections,
 * and a new release never opens it by itself.
 *
 * KNOWN-LIMITATION(system-section-extras-not-listed): the provider, primary connection and update
 * rows that the Health list publishes are counted in the badge but have no line here, only "Open
 * System health ›"; accepted because the sidebar receives them as a count and reading them would
 * run provider queries from the sidebar; to close: have the Health list publish each row's label
 * and target with its id.
 */
export function GlobalSystemCard({ onBeforeNavigate }: { onBeforeNavigate?: () => void }) {
  const model = useInstallationSystemModel();
  const { items, count, label, locked } = useSystemAttention(model);
  const update = useInstallationUpdate();
  const openHealth = useOpenSystemHealth(onBeforeNavigate);
  if (count === 0 && !update) return null;
  // The update card already shows a waiting update; its health line would say the same again.
  const rows = update ? items.filter((item) => item.id !== "upgrades") : items;
  const waiting = update?.entry.kind === "question";
  return (
    <GlobalCard
      kind="globalSystem"
      title="System needs attention"
      icon={SYSTEM_ATTENTION_ICON}
      count={count}
      countLabel={label}
      foldedTag={waiting ? UPDATE_READY_TAG : undefined}
      // The install card's buttons stay in view: up to half the sidebar while it shows.
      maxBodyShare={update ? 0.5 : undefined}
      testID="global-system-card"
    >
      {update ? (
        <InstallationUpdateItem {...update} onBeforeNavigate={onBeforeNavigate} compact />
      ) : null}
      {rows.map((item) => (
        <AttentionLine
          key={item.id}
          item={item}
          locked={locked}
          openHealth={openHealth}
          onBeforeNavigate={onBeforeNavigate}
        />
      ))}
      <PressHighlight
        onPress={openHealth}
        accessibilityRole="link"
        accessibilityHint="Opens the System health list"
        style={[styles.link, taskCardStyles.proseInset]}
        testID="global-system-open-health"
      >
        <Text style={styles.linkText}>Open System health ›</Text>
      </PressHighlight>
    </GlobalCard>
  );
}

// "Update ready", shortened to "Update" before the title truncates; `measure` has no test id.
const UPDATE_READY_TAG = {
  full: <UpdateReadyTag label="Update ready" testID="global-system-update-ready" />,
  short: <UpdateReadyTag label="Update" testID="global-system-update-ready" />,
  measure: <UpdateReadyTag label="Update ready" />,
};

function UpdateReadyTag({ label, testID }: { label: string; testID?: string }) {
  return (
    <View style={styles.tag} testID={testID}>
      <Text style={styles.tagText} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/** One line per thing the installation needs, leading to the Settings card that resolves it. */
function AttentionLine({
  item,
  locked,
  openHealth,
  onBeforeNavigate,
}: {
  item: SystemHealthItem;
  locked: boolean;
  openHealth: () => void;
  onBeforeNavigate?: () => void;
}) {
  const router = useRouter();
  const open = useCallback(() => {
    // A card that needs owner access is unlocked from the Health list's Fix.
    if (item.needsUnlock && locked) {
      openHealth();
      return;
    }
    onBeforeNavigate?.();
    const target = attentionTarget(item);
    if (requestSettingsJump(target)) return;
    // KNOWN-LIMITATION(system-section-card-route): with no settings page open, a line whose fix
    // is a card (not a catalog row) opens the System health list rather than the card; accepted
    // because a card has no address of its own, and the list's Fix opens it; to close: give health
    // cards a settings route parameter.
    router.push(
      item.card || !item.settingId
        ? SYSTEM_HEALTH_ROUTE
        : `/settings/${item.pane.split(".")[0]}?setting=${encodeURIComponent(item.settingId)}`,
    );
  }, [item, locked, onBeforeNavigate, openHealth, router]);
  return (
    <PressHighlight
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={`${item.label}: ${item.status}`}
      style={[styles.line, taskCardStyles.proseInset]}
      testID={`global-system-line-${item.id}`}
    >
      <Text style={styles.lineLabel} numberOfLines={1}>
        {item.label}
      </Text>
      <Text style={styles.lineStatus} numberOfLines={1}>
        {item.status}
      </Text>
    </PressHighlight>
  );
}

/** The jump the Health list's Fix makes for this item. */
function attentionTarget(item: SystemHealthItem): SettingsJumpTarget {
  if (item.card && item.cardHost) {
    revealHealthCard(item.card, item.cardHost);
    return { pane: item.pane, anchorId: healthCardAnchorId(item.cardHost, item.card), focus: true };
  }
  return { pane: item.pane, settingId: item.settingId, focus: true };
}

const styles = StyleSheet.create((theme) => ({
  tag: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 1,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.statusSuccessTint,
  },
  tagText: { color: theme.colors.statusSuccess, fontSize: theme.fontSize.sm },
  line: { flexDirection: "row", gap: theme.spacing[2], paddingVertical: theme.spacing[1.5] },
  lineLabel: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, flexShrink: 1 },
  lineStatus: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 1,
    minWidth: 0,
  },
  link: { paddingVertical: theme.spacing[2] },
  linkText: { color: theme.colors.accent, fontSize: theme.fontSize.sm },
}));
