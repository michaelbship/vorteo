import { useSyncExternalStore } from "react";
import { StyleSheet, UnistylesRuntime } from "react-native-unistyles";
import { VORTON_SHAPE, type ThemeShape } from "@/styles/theme";

export const SIDEBAR_TOUCH_CONTROL_HEIGHT = 44;

function subscribe(listener: () => void) {
  return StyleSheet.addChangeListener(listener);
}

/** The active theme's value for one shape token, as layout code reads it. */
export function readThemeDimension(dimension: keyof ThemeShape): number {
  return UnistylesRuntime.themeName
    ? UnistylesRuntime.getTheme().shape[dimension]
    : VORTON_SHAPE[dimension];
}

/** Use a numeric snapshot so unrelated theme changes do not re-render layout consumers. */
export function useThemeDimension(dimension: keyof ThemeShape): number {
  return useSyncExternalStore(
    subscribe,
    () => readThemeDimension(dimension),
    () => VORTON_SHAPE[dimension],
  );
}
