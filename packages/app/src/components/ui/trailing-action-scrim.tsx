import { useId } from "react";
import { View } from "react-native";
import Svg, { Defs, LinearGradient as SvgLinearGradient, Rect, Stop } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { SurfaceBackdrop } from "@/styles/surface-backdrop";
import type { Theme } from "@/styles/theme";

export const SCRIM_WIDTH = 48;
export const SCRIM_FADE_WIDTH = 24;
const SCRIM_SOLID_OFFSET = "50%";

const DEFAULT_STOPS = [
  { offset: "0%", opacity: 0 },
  { offset: "8.333%", opacity: 0.074 },
  { offset: "16.667%", opacity: 0.259 },
  { offset: "25%", opacity: 0.5 },
  { offset: "33.333%", opacity: 0.741 },
  { offset: "41.667%", opacity: 0.926 },
  { offset: SCRIM_SOLID_OFFSET, opacity: 1 },
  { offset: "100%", opacity: 1 },
] as const;

const FADE_ONLY_STOPS = [
  { offset: "0%", opacity: 0 },
  { offset: "16.667%", opacity: 0.074 },
  { offset: "33.333%", opacity: 0.259 },
  { offset: "50%", opacity: 0.5 },
  { offset: "66.667%", opacity: 0.741 },
  { offset: "83.333%", opacity: 0.926 },
  { offset: "100%", opacity: 1 },
] as const;

function TrailingActionScrimSvg({
  gradientId,
  color,
  fadeOnly = false,
}: {
  gradientId: string;
  color: string;
  fadeOnly?: boolean;
}) {
  const stops = fadeOnly ? FADE_ONLY_STOPS : DEFAULT_STOPS;
  return (
    <Svg width="100%" height="100%" preserveAspectRatio="none">
      <Defs>
        <SvgLinearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
          {/* Vary opacity rather than interpolating toward `transparent`, which crosses black in
              some engines and leaves a grey fringe. */}
          {stops.map((stop) => (
            <Stop
              key={stop.offset}
              offset={stop.offset}
              stopColor={color}
              stopOpacity={stop.opacity}
            />
          ))}
        </SvgLinearGradient>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
    </Svg>
  );
}

const ThemedTrailingActionScrimSvg = withUnistyles(TrailingActionScrimSvg);

const backdropColorMappings: Record<SurfaceBackdrop, (theme: Theme) => { color: string }> = {
  surface0: (theme) => ({ color: theme.colors.surface0 }),
  surface1: (theme) => ({ color: theme.colors.surface1 }),
  surface2: (theme) => ({ color: theme.colors.surface2 }),
  surfaceSelectedTab: (theme) => ({ color: theme.colors.surfaceSelectedTab }),
  surfaceSidebar: (theme) => ({ color: theme.colors.surfaceSidebar }),
  surfaceSidebarHover: (theme) => ({ color: theme.colors.surfaceSidebarHover }),
  surfaceSidebarSelected: (theme) => ({ color: theme.colors.surfaceSidebarSelected }),
  depthInstall: (theme) => ({ color: theme.colors.depthInstall }),
  depthWorkspace: (theme) => ({ color: theme.colors.depthWorkspace }),
  depthThread: (theme) => ({ color: theme.colors.depthThread }),
  depthCard: (theme) => ({ color: theme.colors.depthCard }),
  depthSubagent: (theme) => ({ color: theme.colors.depthSubagent }),
};

/** Fades trailing content into the surface beneath an absolutely overlaid action. */
export function TrailingActionScrim({
  backdrop,
  variant = "default",
  testID,
}: {
  backdrop: SurfaceBackdrop;
  /** `"fade"` renders a 24px relative 0→100% fade strip to sit beside a variable-width solid rail. */
  variant?: "default" | "fade";
  testID?: string;
}) {
  // React-generated ids contain characters that are invalid inside SVG fragment references.
  const gradientId = `trailing-action-scrim-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const fadeOnly = variant === "fade";
  return (
    <View style={fadeOnly ? styles.fadeStrip : styles.scrim} pointerEvents="none" testID={testID}>
      <ThemedTrailingActionScrimSvg
        gradientId={gradientId}
        fadeOnly={fadeOnly}
        uniProps={backdropColorMappings[backdrop]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  scrim: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    width: SCRIM_WIDTH,
  },
  fadeStrip: {
    position: "relative",
    width: SCRIM_FADE_WIDTH,
    alignSelf: "stretch",
  },
});
