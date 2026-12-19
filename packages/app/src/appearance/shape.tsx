import { useSyncExternalStore } from "react";
import { StyleSheet, UnistylesRuntime } from "react-native-unistyles";
import {
  VORTON_SHAPE,
  type ThemeAffordance,
  type ThemeChrome,
  type ThemeShape,
} from "@/styles/theme";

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

/** How the active theme frames its panels: floating islands (the default) or docked. */
export function readThemeChrome(): ThemeChrome {
  return UnistylesRuntime.themeName ? UnistylesRuntime.getTheme().chrome : "floating";
}

export function useIsDockedChrome(): boolean {
  return useSyncExternalStore(subscribe, readThemeChrome, () => "floating" as const) === "docked";
}

/** How the active theme draws clickable controls at rest: stock (the default) or hairline. */
export function readThemeAffordance(): ThemeAffordance {
  return UnistylesRuntime.themeName ? UnistylesRuntime.getTheme().affordance : "stock";
}

export function useIsHairlineAffordance(): boolean {
  return (
    useSyncExternalStore(subscribe, readThemeAffordance, () => "stock" as const) === "hairline"
  );
}

/** Whether the active theme declared its five depth shades. */
export function readThemeDepthDeclared(): boolean {
  return UnistylesRuntime.themeName ? UnistylesRuntime.getTheme().depth.declared : false;
}

export function useIsDepthDeclared(): boolean {
  return useSyncExternalStore(subscribe, readThemeDepthDeclared, () => false);
}
