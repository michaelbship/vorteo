import { useCallback } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronRight } from "lucide-react-native";
import { taskCardStyles, TASK_CARD_BODY_INSET } from "@/agent-stream/task-card-styles";
import {
  sectionDividerBleedStyle,
  useSectionDividerBleed,
} from "@/components/sidebar/global-card-shell";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { PressHighlight } from "@/components/ui/press-highlight";
import { buildProviderSettingsRoute } from "@/utils/host-routes";
import { accountOrderSentences, type AccountOrderLine } from "./account-order-line";

/** The family whose accounts move; its Settings card holds the order and the switch. */
const MOVING_FAMILY = "claude";
const Chevron = withUnistyles(ChevronRight);

/**
 * "Moving in order" in the place of "Best now" while moves are on: one sentence about what
 * happens to threads next. Pressing it opens the account order in Settings.
 * KNOWN-LIMITATION(account-order-card-older-daemon): a daemon without the status read shows no
 * line, and the app does not estimate one; accepted because a guess could disagree with real
 * moves; to close: none needed once every daemon reports the status read.
 */
export function AccountOrderBox({ line, now }: { line: AccountOrderLine; now: number }) {
  const { sentence, skipped } = accountOrderSentences(line, now);
  const bleed = useSectionDividerBleed();
  const open = useCallback(() => router.push(buildProviderSettingsRoute(MOVING_FAMILY)), []);
  const stopped = line.kind === "all-out";
  return (
    <PressHighlight
      onPress={open}
      style={[
        taskCardStyles.proseInset,
        sectionDividerBleedStyle(bleed, TASK_CARD_BODY_INSET),
        styles.box,
      ]}
      accessibilityRole="button"
      accessibilityLabel={`Moving in order. ${sentence}${
        skipped ? ` ${skipped}` : ""
      } Opens the account order in Settings.`}
      testID="account-order-line"
    >
      <View style={styles.header}>
        {stopped ? <View style={styles.stoppedDot} testID="account-order-line-stopped" /> : null}
        <Text style={styles.label}>Moving in order</Text>
        <Chevron size={12} uniProps={mutedIconColorMapping} />
      </View>
      <Text style={styles.sentence} numberOfLines={2}>
        {sentence}
      </Text>
      {skipped ? (
        <Text style={styles.skipped} numberOfLines={2}>
          {skipped}
        </Text>
      ) : null}
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Flat header separated from the lanes by a full-width rule matching Best now and the footer.
  box: {
    paddingTop: theme.spacing[1],
    paddingBottom: theme.spacing[3],
    marginBottom: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.divider,
    gap: 2,
  },
  header: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  stoppedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.statusWarning,
  },
  label: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: 10,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  sentence: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  skipped: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm - 1,
  },
}));
