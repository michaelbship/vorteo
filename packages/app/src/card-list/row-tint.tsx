import { useEffect } from "react";
import { StyleSheet } from "react-native-unistyles";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import type { SidebarStatusKeyState } from "@/utils/sidebar-agent-state";
import { BAND_CHANGE_FADE_MS, BAND_CHANGE_TINT_MS } from "./band-change";

/** How strongly a coloured state washes the row; grey states use the row's hover fill instead. */
const COLOURED_TINT_OPACITY = 0.16;

/**
 * A short wash behind a row that has just moved to another group, so the eye can follow it: the
 * new state's colour for a request, a failure or work to review, the row's hover fill otherwise.
 * It holds, then fades; under reduced motion it holds just as long, then switches off instead of
 * fading. It never takes a press and never changes the row's size. Give it a new `key` for each
 * move so a second move starts it again.
 */
export function CardRowTint({ bucket }: { bucket: SidebarStatusKeyState | null }) {
  const reducedMotion = useReducedMotion();
  let tone = styles.quiet;
  if (bucket === "needs_input") tone = styles.needsInput;
  else if (bucket === "failed") tone = styles.failed;
  else if (bucket === "attention") tone = styles.attention;
  const start = tone === styles.quiet ? 1 : COLOURED_TINT_OPACITY;
  const opacity = useSharedValue(start);
  useEffect(() => {
    opacity.value = start;
    // The hold is how the eye finds the row, so reduced motion keeps it and drops only the fade.
    // Reanimated's default would skip the delay too under reduced motion.
    opacity.value = withDelay(
      BAND_CHANGE_TINT_MS,
      withTiming(0, { duration: reducedMotion ? 0 : BAND_CHANGE_FADE_MS }),
      ReduceMotion.Never,
    );
  }, [opacity, reducedMotion, start]);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View testID="card-row-tint" style={[styles.tint, tone, fade]} />;
}

// The status colours every mark uses for a request, a failure and work that went well.
const styles = StyleSheet.create((theme) => ({
  tint: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: theme.borderRadius.lg,
    pointerEvents: "none",
  },
  needsInput: { backgroundColor: theme.colors.statusDotWarning },
  failed: { backgroundColor: theme.colors.statusDotDanger },
  attention: { backgroundColor: theme.colors.statusDotSuccess },
  quiet: { backgroundColor: theme.colors.surfaceSidebarHover },
}));
