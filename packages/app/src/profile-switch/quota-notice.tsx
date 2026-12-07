import { memo, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { usageLimitLineLabel, type UsageLimitStopRun } from "@/usage-limit/model";

interface QuotaNoticeProps {
  /** The run of stops this line stands for; a lone stop when the presentation has none. */
  run?: UsageLimitStopRun;
  /** When the stop was recorded. */
  at: Date;
}

/**
 * The conversation's record that the thread stopped at its account's usage limit: one plain line
 * per run of stops. What to do about it lives in the card above the message box, which shows only
 * while the limit holds, so this line never offers an action that no longer applies.
 */
export const QuotaNotice = memo(function QuotaNotice({ run, at }: QuotaNoticeProps) {
  const label = useMemo(
    () => usageLimitLineLabel(run ?? { count: 1, firstAt: at, lastAt: at }, { now: new Date() }),
    [run, at],
  );
  return (
    <View style={styles.container} testID="usage-limit-marker">
      <View style={styles.line} />
      <Text style={styles.text}>{label}</Text>
      <View style={styles.line} />
    </View>
  );
});

// Matches the compaction and account-switch markers, the conversation's other boundaries.
const styles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
  },
  line: { flex: 1, height: 1, backgroundColor: theme.colors.border },
  text: {
    flexShrink: 1,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
