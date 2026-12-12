import { Box, Monitor, KeyRound } from "lucide-react-native";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { findInstallationEnvironment, readExecutionInstallation } from "./policy";
import { useSidebarRowTone } from "@/components/sidebar/row-tone";
import { MarkHint } from "@/components/ui/mark-hint";
import {
  RUNS_IN_CONTAINER_EXPLANATION,
  RUNS_ON_HOST_EXPLANATION,
} from "@/components/sidebar/explanations";

const ThemedBox = withUnistyles(Box);
const ThemedMonitor = withUnistyles(Monitor);
const ThemedKey = withUnistyles(KeyRound);
const neutral = (theme: Theme) => ({ color: theme.colors.foreground });
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const subdued = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });

export function useExecutionEnvironmentKind(serverId: string | null): "host" | "container" | null {
  const environment = serverId
    ? findInstallationEnvironment(readExecutionInstallation(), serverId)
    : null;
  return environment?.kind ?? null;
}

export function ExecutionEnvironmentIcon({
  serverId,
  hostOnly = false,
  muted = false,
  color = "default",
  size = ICON_SIZE.sm,
  keyBackdrop = "surface2",
  columnWidth,
  explain = false,
}: {
  /** Say what the icon means on hover. Off inside menus and buttons that already name it. */
  explain?: boolean;
  serverId: string | null;
  hostOnly?: boolean;
  muted?: boolean;
  /** `"muted"` matches hover-card and tooltip secondary rows; `"default"` follows the row tone. */
  color?: "default" | "muted";
  size?: number;
  /** Background fill behind the Host key badge so it knocks out cleanly on its surface. */
  keyBackdrop?: "surface2" | "surface1";
  /** Centers the icon in a fixed-width column, so it lines up with the icons beside it. */
  columnWidth?: number;
}) {
  // Inside a sidebar row the icon takes the row's tone, like the lock and schedule marks beside it.
  const tone = useSidebarRowTone();
  const kind = useExecutionEnvironmentKind(serverId);
  if (!kind || (hostOnly && kind !== "host")) return null;
  let palette = neutral;
  if (color === "muted") palette = mutedColor;
  else if (muted || tone === "calm") palette = subdued;
  const glyph = environmentGlyph(kind, size, palette, keyBackdrop);
  const icon = explain ? (
    <MarkHint
      asChild
      {...(kind === "container" ? RUNS_IN_CONTAINER_EXPLANATION : RUNS_ON_HOST_EXPLANATION)}
    >
      {glyph}
    </MarkHint>
  ) : (
    glyph
  );
  return columnWidth ? <View style={[styles.column, { width: columnWidth }]}>{icon}</View> : icon;
}

function environmentGlyph(
  kind: "host" | "container",
  size: number,
  palette: (theme: Theme) => { color: string },
  keyBackdrop: "surface2" | "surface1",
) {
  if (kind === "container")
    return (
      <View
        style={[styles.container, size !== ICON_SIZE.sm && { width: size, height: size }]}
        testID="execution-environment-container-icon"
        accessibilityLabel="Runs in dev container"
      >
        <ThemedBox size={size} uniProps={palette} />
      </View>
    );
  const hostWidth = size + Math.max(3, Math.round(size * 0.25));
  return (
    <View
      style={[styles.monitor, size !== ICON_SIZE.sm && { width: hostWidth, height: size }]}
      testID="execution-environment-host-icon"
      accessibilityLabel="Runs on host"
    >
      <ThemedMonitor size={size} uniProps={palette} />
      <View style={[styles.key, keyBackdrop === "surface1" && styles.keySurface1]}>
        <ThemedKey size={Math.max(6, Math.round(size / 2))} uniProps={palette} />
      </View>
    </View>
  );
}

export function useHasExecutionEnvironment(serverId: string | null) {
  return Boolean(serverId && findInstallationEnvironment(readExecutionInstallation(), serverId));
}

const styles = StyleSheet.create((theme) => ({
  column: { alignItems: "center", justifyContent: "center", flexShrink: 0 },
  container: {
    width: theme.iconSize.sm,
    height: theme.iconSize.sm,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  monitor: {
    width: theme.iconSize.sm + theme.spacing[1],
    height: theme.iconSize.sm,
    flexShrink: 0,
  },
  key: {
    position: "absolute",
    right: 0,
    bottom: 0,
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.sm,
  },
  keySurface1: {
    backgroundColor: theme.colors.surface1,
  },
}));
