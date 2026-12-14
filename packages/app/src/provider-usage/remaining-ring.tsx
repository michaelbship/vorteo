import type { ReactNode } from "react";
import { Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";

const circumference = 2 * Math.PI * 10;
function Ring({
  remaining,
  stale,
  accent,
  gray,
  children,
}: {
  remaining: number | null;
  stale: boolean;
  accent: string;
  gray: string;
  children?: ReactNode;
}) {
  const percentSign = Math.round(remaining ?? 0) === 100 ? "" : "%";
  return (
    <View
      style={styles.ring}
      testID="preset-remaining-ring"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={[styles.svg, stale && children ? styles.staleSvg : null]} pointerEvents="none">
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Circle cx={11} cy={11} r={10} fill="none" stroke={gray} strokeWidth={2} />
          {remaining !== null && remaining > 0 ? (
            <Circle
              cx={11}
              cy={11}
              r={10}
              fill="none"
              stroke={accent}
              strokeWidth={2}
              strokeDasharray={`${(circumference * remaining) / 100} ${circumference * (1 - remaining / 100)}`}
              // A transform string, not rotation/origin: react-native-svg's web layer turns
              // origin into a transform-origin DOM attribute, which React rejects.
              transform="rotate(-90 11 11)"
            />
          ) : null}
        </Svg>
      </View>
      {children ? (
        <View style={styles.centerIcon} pointerEvents="none">
          {children}
        </View>
      ) : (
        <Text style={styles.value}>
          {remaining === null ? "?" : `${Math.round(remaining)}${percentSign}${stale ? "*" : ""}`}
        </Text>
      )}
    </View>
  );
}
const ThemedRing = withUnistyles(Ring);
const palette = (theme: Theme) => ({
  accent: theme.colors.statusDotRunning,
  gray: theme.colors.foregroundExtraMuted,
});
export function RemainingRing({
  remaining,
  stale,
  children,
}: {
  remaining: number | null;
  stale: boolean;
  children?: ReactNode;
}) {
  return (
    <ThemedRing remaining={remaining} stale={stale} uniProps={palette}>
      {children}
    </ThemedRing>
  );
}
const styles = StyleSheet.create((theme) => ({
  ring: { width: 22, height: 22, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  svg: { position: "absolute", top: 0, left: 0, width: 22, height: 22 },
  staleSvg: { opacity: 0.55 },
  centerIcon: { alignItems: "center", justifyContent: "center" },
  value: { color: theme.colors.foregroundMuted, fontSize: 8, fontWeight: "500" },
}));
