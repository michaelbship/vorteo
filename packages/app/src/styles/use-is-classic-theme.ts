import { useSyncExternalStore } from "react";
import { StyleSheet, UnistylesRuntime } from "react-native-unistyles";

function subscribeTheme(listener: () => void) {
  return StyleSheet.addChangeListener(listener);
}

function readIsClassicTheme(): boolean {
  return UnistylesRuntime.themeName ? UnistylesRuntime.getTheme().appearance !== null : true;
}

/** True on the classic themes (Starship, Dark Star, Ember); false on the Strata themes. */
export function useIsClassicTheme(): boolean {
  return useSyncExternalStore(subscribeTheme, readIsClassicTheme, () => true);
}
