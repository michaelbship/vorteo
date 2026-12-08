import { useMemo } from "react";
import { Text, View } from "react-native";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Minus,
  Server,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useProviderIcon } from "@/components/provider-icons";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import type { TickState } from "@/components/import-conversations/model";
import { accentColor, onAccentColor, styles } from "@/components/import-conversations/styles";

export const ThemedArrowRight = withUnistyles(ArrowRight);
export const ThemedCheck = withUnistyles(Check);
export const ThemedChevronDown = withUnistyles(ChevronDown);
export const ThemedChevronRight = withUnistyles(ChevronRight);
export const ThemedMinus = withUnistyles(Minus);
export const ThemedServer = withUnistyles(Server);
export const ThemedShieldCheck = withUnistyles(ShieldCheck);
export const ThemedTriangleAlert = withUnistyles(TriangleAlert);
export const ThemedSpinner = withUnistyles(LoadingSpinner);

function ProviderGlyph({
  provider,
  serverId,
  size,
  color = "",
}: {
  provider: string;
  serverId: string | null;
  size: number;
  color?: string;
}) {
  const Icon = useProviderIcon(provider, serverId);
  return <Icon size={size} color={color} />;
}

export const ThemedProviderGlyph = withUnistyles(ProviderGlyph);

export function StepHeading({ title, lead }: { title: string; lead: string }) {
  return (
    <View style={styles.heading}>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.lead}>{lead}</Text>
    </View>
  );
}

/** The selection mark inside a pressable row; the row carries the checkbox role. */
export function Tick({ state, round = false }: { state: TickState; round?: boolean }) {
  return (
    <View
      style={[
        styles.tick,
        round && styles.tickRound,
        state === "all" && styles.tickOn,
        state === "some" && styles.tickPartial,
      ]}
    >
      {state === "all" ? <ThemedCheck size={14} strokeWidth={3} uniProps={onAccentColor} /> : null}
      {state === "some" ? <ThemedMinus size={14} strokeWidth={3} uniProps={accentColor} /> : null}
    </View>
  );
}

export function ActivityTime({ date }: { date: string }) {
  const parsed = useMemo(() => new Date(date), [date]);
  return useTimeAgo(parsed);
}

export function ProgressBar({ done, total }: { done: number; total: number }) {
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const progress = useMemo(() => ({ min: 0, max: total, now: done }), [done, total]);
  return (
    <View
      style={styles.progressTrack}
      accessibilityRole="progressbar"
      accessibilityValue={progress}
    >
      <View
        style={[
          styles.progressFill,
          inlineUnistylesStyle({ width: `${percent}%` as `${number}%` }),
        ]}
      />
    </View>
  );
}
