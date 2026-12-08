import { Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";

interface ArcProps {
  radius: number;
  width: number;
  remaining: number;
  color: string;
}

/** The part of a circle still left, starting at twelve o'clock. */
function Arc({ radius, width, remaining, color }: ArcProps) {
  if (remaining <= 0) return null;
  const circumference = 2 * Math.PI * radius;
  return (
    <Circle
      cx={14}
      cy={14}
      r={radius}
      fill="none"
      stroke={color}
      strokeWidth={width}
      strokeDasharray={`${(circumference * remaining) / 100} ${circumference * (1 - remaining / 100)}`}
      // A transform string, not rotation/origin: react-native-svg's web layer turns
      // origin into a transform-origin DOM attribute, which React rejects.
      transform="rotate(-90 14 14)"
    />
  );
}

function Ring({
  remaining,
  account,
  stale,
  accent,
  gray,
}: {
  remaining: number | null;
  account: number | null;
  stale: boolean;
  accent: string;
  gray: string;
}) {
  const percentSign = Math.round(remaining ?? 0) === 100 ? "" : "%";
  // With the account's own room shown outside, the thread's ring steps in to make space.
  const radius = account === null ? 12 : 10.5;
  return (
    <View
      style={styles.ring}
      testID="preset-remaining-ring"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={styles.svg} pointerEvents="none">
        <Svg width={28} height={28} viewBox="0 0 28 28">
          {account !== null ? (
            <>
              <Circle cx={14} cy={14} r={13.25} fill="none" stroke={gray} strokeWidth={1.5} />
              <Arc radius={13.25} width={1.5} remaining={account} color={accent} />
            </>
          ) : null}
          <Circle cx={14} cy={14} r={radius} fill="none" stroke={gray} strokeWidth={2.5} />
          {remaining !== null ? (
            <Arc radius={radius} width={2.5} remaining={remaining} color={accent} />
          ) : null}
        </Svg>
      </View>
      <Text style={styles.value}>
        {remaining === null ? "?" : `${Math.round(remaining)}${percentSign}${stale ? "*" : ""}`}
      </Text>
    </View>
  );
}
const ThemedRing = withUnistyles(Ring);
const palette = (theme: Theme) => ({
  accent: theme.colors.statusDotRunning,
  gray: theme.colors.foregroundExtraMuted,
});
/**
 * What the thread's model has left. When that model's own limit is below its account's (Claude's
 * per-model weekly limits), a thin outer arc shows what the account's other models have left.
 */
export function RemainingRing({
  remaining,
  account = null,
  stale,
}: {
  remaining: number | null;
  account?: number | null;
  stale: boolean;
}) {
  return <ThemedRing remaining={remaining} account={account} stale={stale} uniProps={palette} />;
}
const styles = StyleSheet.create((theme) => ({
  ring: { width: 28, height: 28, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  svg: { position: "absolute", top: 0, left: 0, width: 28, height: 28 },
  value: { color: theme.colors.foregroundMuted, fontSize: 8, fontWeight: "500" },
}));
