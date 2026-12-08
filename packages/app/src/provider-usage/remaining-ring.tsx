import { useMemo } from "react";
import { Text, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Theme } from "@/styles/theme";
import { ringLegend, type RingLimit, type RingReading } from "./ring-reading";

/**
 * Which of two designs the ring draws until the owner picks one; the other is then deleted.
 * "rings": two circles, the account's thick and the model's thin around it.
 * "halves": one circle split in two, the account's on the left and the model's on the right.
 */
const RING_DESIGN = "rings" as "rings" | "halves";

const SIZE = 28;
const CENTER = SIZE / 2;
// Thick is the account and thin is the model in both designs. The rings keep 1.5 px apart and
// leave the number at least a pixel clear of the inner edge at 1x.
const THICK = 2.25;
const THIN = 1;
const RINGS = {
  model: { radius: CENTER - THIN / 2, width: THIN },
  account: { radius: CENTER - THIN - 1.5 - THICK / 2, width: THICK },
  single: { radius: CENTER - 1.25, width: 2.5 },
};
const HALVES = {
  account: { radius: CENTER - 2.5 / 2, width: 2.5 },
  model: { radius: CENTER - THIN / 2, width: THIN },
};
/** The gap at the top and bottom between the two halves, in degrees. */
const HALF_GAP = 10;
/** An empty track stays faint so the filled part reads first; a used-up one is solid red. */
const TRACK_OPACITY = 0.4;

interface Colors {
  fill: string;
  track: string;
  out: string;
}

const isOut = (limit: RingLimit) => limit.remaining <= 0;
const share = (limit: RingLimit) => Math.max(0, Math.min(100, limit.remaining)) / 100;

function point(radius: number, degrees: number) {
  const radians = ((degrees - 90) * Math.PI) / 180;
  return `${CENTER + radius * Math.cos(radians)} ${CENTER + radius * Math.sin(radians)}`;
}

/** An arc clockwise from `from` to `to`, in degrees from twelve o'clock. */
function arcPath(radius: number, from: number, to: number) {
  const large = to - from > 180 ? 1 : 0;
  return `M ${point(radius, from)} A ${radius} ${radius} 0 ${large} 1 ${point(radius, to)}`;
}

/** A whole circle, its track red when the limit is used up, filled clockwise from twelve. */
function Circular({
  limit,
  radius,
  width,
  colors,
}: {
  limit: RingLimit | null;
  radius: number;
  width: number;
  colors: Colors;
}) {
  const out = limit !== null && isOut(limit);
  const circumference = 2 * Math.PI * radius;
  const filled = limit ? circumference * share(limit) : 0;
  return (
    <>
      <Circle
        cx={CENTER}
        cy={CENTER}
        r={radius}
        fill="none"
        stroke={out ? colors.out : colors.track}
        strokeOpacity={out ? 1 : TRACK_OPACITY}
        strokeWidth={width}
      />
      {filled > 0 ? (
        <Circle
          cx={CENTER}
          cy={CENTER}
          r={radius}
          fill="none"
          stroke={colors.fill}
          strokeWidth={width}
          strokeDasharray={`${filled} ${circumference - filled}`}
          // A transform string, not rotation/origin: react-native-svg's web layer turns
          // origin into a transform-origin DOM attribute, which React rejects.
          transform={`rotate(-90 ${CENTER} ${CENTER})`}
        />
      ) : null}
    </>
  );
}

/** One half, drained from the top: the account's down the left, the model's down the right. */
function Half({
  limit,
  side,
  radius,
  width,
  colors,
}: {
  limit: RingLimit;
  side: "left" | "right";
  radius: number;
  width: number;
  colors: Colors;
}) {
  const span = 180 - HALF_GAP;
  const top = side === "right" ? HALF_GAP / 2 : 360 - HALF_GAP / 2;
  const sweep = span * share(limit);
  const whole =
    side === "right" ? arcPath(radius, top, top + span) : arcPath(radius, top - span, top);
  const filled =
    side === "right" ? arcPath(radius, top, top + sweep) : arcPath(radius, top - sweep, top);
  return (
    <>
      <Path
        d={whole}
        fill="none"
        stroke={isOut(limit) ? colors.out : colors.track}
        strokeOpacity={isOut(limit) ? 1 : TRACK_OPACITY}
        strokeWidth={width}
      />
      {sweep > 0 ? <Path d={filled} fill="none" stroke={colors.fill} strokeWidth={width} /> : null}
    </>
  );
}

function Shapes({ ring, colors }: { ring: RingReading; colors: Colors }) {
  const { account, model } = ring;
  if (!account || !model) {
    const { radius, width } = RINGS.single;
    return <Circular limit={account ?? model} radius={radius} width={width} colors={colors} />;
  }
  if (RING_DESIGN === "halves")
    return (
      <>
        <Half limit={account} side="left" {...HALVES.account} colors={colors} />
        <Half limit={model} side="right" {...HALVES.model} colors={colors} />
      </>
    );
  return (
    <>
      <Circular limit={model} {...RINGS.model} colors={colors} />
      <Circular limit={account} {...RINGS.account} colors={colors} />
    </>
  );
}

function Middle({ ring, outColor }: { ring: RingReading; outColor: string }) {
  if (ring.backIn) return <Text style={[styles.value, { color: outColor }]}>{ring.backIn}</Text>;
  if (ring.value === null) return <Text style={styles.value}>?</Text>;
  const value = Math.round(ring.value);
  // A smaller percent sign keeps three characters clear of the ring.
  return (
    <Text style={styles.value}>
      {value}
      {value === 100 ? null : <Text style={styles.percent}>%</Text>}
    </Text>
  );
}

function Ring({
  ring,
  stale,
  fill,
  track,
  out,
}: {
  ring: RingReading;
  stale: boolean;
  fill: string;
  track: string;
  out: string;
}) {
  const colors = useMemo(() => ({ fill, track, out }), [fill, track, out]);
  return (
    <View
      style={[styles.ring, stale ? styles.stale : null]}
      testID="preset-remaining-ring"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={styles.svg} pointerEvents="none">
        <Svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`}>
          <Shapes ring={ring} colors={colors} />
        </Svg>
      </View>
      <Middle ring={ring} outColor={out} />
    </View>
  );
}
const ThemedRing = withUnistyles(Ring);
const palette = (theme: Theme) => ({
  fill: theme.colors.statusDotRunning,
  track: theme.colors.foregroundExtraMuted,
  out: theme.colors.statusDotDanger,
});

const PLACES =
  RING_DESIGN === "halves"
    ? { account: "Left", model: "Right" }
    : { account: "Thick ring", model: "Thin ring" };

/**
 * What the thread can still use. With a model that has its own limit (Claude's per-model weekly
 * limits), the account's limit is drawn thick and the model's thin. The number is the account's
 * room, or the model's when only the account is used up; hovering names each.
 */
export function RemainingRing({ ring, stale }: { ring: RingReading; stale: boolean }) {
  const legend = ringLegend(ring, PLACES);
  const themed = <ThemedRing ring={ring} stale={stale} uniProps={palette} />;
  if (legend.length === 0) return themed;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild passive>
        <View testID="preset-remaining-ring-hover">{themed}</View>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" offset={8} testID="preset-remaining-ring-legend">
        {legend.map((line) => (
          <Text key={line} style={styles.legend}>
            {line}
          </Text>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}
const styles = StyleSheet.create((theme) => ({
  ring: {
    width: SIZE,
    height: SIZE,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  stale: { opacity: 0.5 },
  svg: { position: "absolute", top: 0, left: 0, width: SIZE, height: SIZE },
  value: { color: theme.colors.foregroundMuted, fontSize: 8, fontWeight: "500" },
  percent: { fontSize: 5.5 },
  legend: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm * 1.4,
  },
}));
