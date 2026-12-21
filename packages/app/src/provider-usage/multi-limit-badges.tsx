import { memo } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ArrowRight, Brain, Calendar, Clock, Coins, Timer } from "lucide-react-native";
import { FadeText } from "@/components/ui/fade-text";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import type { Theme } from "@/styles/theme";
import type {
  AccountMultiLimit,
  ModelCapReading,
  MultiLimitTone,
  WindowReading,
} from "./multi-limit";

const ThemedTimer = withUnistyles(Timer);
const ThemedCalendar = withUnistyles(Calendar);
const ThemedBrain = withUnistyles(Brain);
const ThemedCoins = withUnistyles(Coins);
const ThemedClock = withUnistyles(Clock);
const ThemedArrowRight = withUnistyles(ArrowRight);

function iconColorFor(tone: MultiLimitTone) {
  return function iconColor(theme: Theme) {
    if (tone === "danger") return { color: theme.colors.destructive };
    if (tone === "warning") return { color: theme.colors.statusWarning };
    return { color: theme.colors.foregroundMuted };
  };
}

const ICON_DEFAULT = iconColorFor("default");
const ICON_WARNING = iconColorFor("warning");
const ICON_DANGER = iconColorFor("danger");
const ICON_MUTED = iconColorFor("muted");

function iconUniProps(tone: MultiLimitTone) {
  if (tone === "danger") return ICON_DANGER;
  if (tone === "warning") return ICON_WARNING;
  if (tone === "muted") return ICON_MUTED;
  return ICON_DEFAULT;
}

function textToneStyle(tone: MultiLimitTone) {
  if (tone === "danger") return styles.danger;
  if (tone === "warning") return styles.warning;
  if (tone === "muted") return styles.muted;
  return styles.defaultText;
}

function WindowToken({
  kind,
  reading,
  testID,
}: {
  kind: "burst" | "weekly";
  reading: WindowReading;
  testID?: string;
}) {
  const Icon = kind === "burst" ? ThemedTimer : ThemedCalendar;
  return (
    <View style={styles.token} testID={testID}>
      <Icon size={11} strokeWidth={2} uniProps={iconUniProps(reading.tone)} />
      <Text style={[styles.valueText, textToneStyle(reading.tone)]}>{reading.pctText}</Text>
    </View>
  );
}

function ModelCapToken({ cap, testID }: { cap: ModelCapReading; testID?: string }) {
  return (
    <View style={[styles.token, styles.modelToken]} testID={testID}>
      <View testID={testID ? `${testID}-icon-brain` : undefined}>
        <ThemedBrain size={10} strokeWidth={2} uniProps={iconUniProps(cap.tone)} />
      </View>
      <FadeText style={[styles.modelText, textToneStyle(cap.tone)]}>{cap.valueText}</FadeText>
    </View>
  );
}

function CreditsToken({
  text,
  tone,
  testID,
}: {
  text: string;
  tone: MultiLimitTone;
  testID?: string;
}) {
  return (
    <View style={styles.token} testID={testID}>
      <ThemedCoins size={11} strokeWidth={2} uniProps={iconUniProps(tone)} />
      <Text style={[styles.valueText, textToneStyle(tone)]}>{text}</Text>
    </View>
  );
}

function OutToken({ testID }: { testID?: string }) {
  return (
    <View style={styles.token} testID={testID}>
      <ThemedClock size={11} strokeWidth={2} uniProps={ICON_DANGER} />
      <Text style={[styles.valueText, styles.danger]}>Out</Text>
    </View>
  );
}

/**
 * Compact multi-limit readout rendered across both Quotas account rows and the Composer Profile
 * route strip using intuitive glyphs (Timer 5h, Calendar 7d, Brain model cap, Coins credits,
 * Clock out). Wraps in a hover/touch-hold tooltip that spells out every window in full.
 */
export const MultiLimitBadges = memo(function MultiLimitBadges({
  reading,
  testIDPrefix,
  showModelCap = true,
  showAccountLimit = true,
  compact = false,
}: {
  reading: AccountMultiLimit;
  testIDPrefix?: string;
  showModelCap?: boolean;
  showAccountLimit?: boolean;
  compact?: boolean;
}) {
  if (reading.kind === "unknown") return null;

  const accountKind = showAccountLimit ? reading.kind : null;

  const prefix = (suffix: string) => (testIDPrefix ? `${testIDPrefix}-${suffix}` : undefined);

  const content = (
    <View style={styles.badgeRow} testID={prefix("multi-limit")}>
      {accountKind === "quiet" && reading.quietText ? (
        <Text
          style={[styles.quietText, textToneStyle(reading.quietTone ?? "default")]}
          numberOfLines={compact ? 2 : 1}
          testID={prefix("quiet")}
        >
          {reading.quietText}
        </Text>
      ) : null}
      {accountKind === "dual" && reading.burst && reading.weekly ? (
        <>
          <WindowToken kind="burst" reading={reading.burst} testID={prefix("burst")} />
          <WindowToken kind="weekly" reading={reading.weekly} testID={prefix("weekly")} />
        </>
      ) : null}
      {accountKind === "credits" && reading.creditsText ? (
        <CreditsToken
          text={reading.creditsText}
          tone={reading.creditsTone ?? "muted"}
          testID={prefix("credits")}
        />
      ) : null}
      {accountKind === "out" ? <OutToken testID={prefix("out")} /> : null}
      {showModelCap && reading.modelCap ? (
        <ModelCapToken cap={reading.modelCap} testID={prefix(`model-${reading.modelCap.family}`)} />
      ) : null}
    </View>
  );

  return (
    <Tooltip delayDuration={200} enabledOnDesktop enabledOnMobile>
      <TooltipTrigger asChild>{content}</TooltipTrigger>
      <TooltipContent maxWidth={280}>
        <TooltipText label={reading.tooltipTitle} description={reading.tooltipDescription} />
      </TooltipContent>
    </Tooltip>
  );
});

/** Compact "→ Account" token shared between Profile Route Strip and BestNow. */
export const NextAccountBadge = memo(function NextAccountBadge({
  name,
  detail,
  testID,
}: {
  name: string;
  detail?: string;
  testID?: string;
}) {
  const body = (
    <View style={styles.nextWrap} testID={testID}>
      <ThemedArrowRight size={11} strokeWidth={2} uniProps={ICON_MUTED} />
      <FadeText style={styles.nextName}>{name}</FadeText>
    </View>
  );
  if (!detail) return body;
  return (
    <Tooltip delayDuration={200} enabledOnDesktop enabledOnMobile>
      <TooltipTrigger asChild>{body}</TooltipTrigger>
      <TooltipContent maxWidth={260}>
        <TooltipText label={`Next: ${name}`} description={detail} />
      </TooltipContent>
    </Tooltip>
  );
});

const styles = StyleSheet.create((theme) => ({
  badgeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    columnGap: 5,
    rowGap: 2,
    flexShrink: 0,
    maxWidth: "100%",
  },
  token: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2.5,
    flexShrink: 0,
  },
  modelToken: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: 112,
  },
  valueText: {
    fontSize: theme.fontSize.sm - 1,
    fontWeight: theme.fontWeight.semibold,
    fontVariant: ["tabular-nums"],
  },
  modelText: {
    fontSize: theme.fontSize.sm - 1,
    fontWeight: theme.fontWeight.medium,
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
    minWidth: 0,
  },
  quietText: {
    fontSize: theme.fontSize.sm - 1,
    fontWeight: theme.fontWeight.medium,
    fontVariant: ["tabular-nums"],
  },
  defaultText: { color: theme.colors.foreground },
  muted: { color: theme.colors.foregroundMuted },
  warning: { color: theme.colors.statusWarning },
  danger: { color: theme.colors.destructive },

  nextWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    flexShrink: 0,
    maxWidth: "100%",
  },
  nextName: {
    fontSize: theme.fontSize.sm - 1,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
    minWidth: 0,
  },
}));
