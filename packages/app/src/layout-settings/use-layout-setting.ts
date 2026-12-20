import { createContext, useContext } from "react";
import { useStoredAppSettings, type AppSettings } from "@/hooks/use-settings";
import {
  NO_LAYOUT_SUGGESTIONS,
  resolveLayoutSetting,
  type LayoutSettingKey,
  type LayoutSettingWord,
  type LayoutSuggestions,
  type ResolvedLayoutSetting,
} from "./registry";

const StartupSettingsContext = createContext<AppSettings | null>(null);

/**
 * The settings the app drew its first frame from, until the stored settings load. On the web the
 * appearance provider renders from a synchronous startup copy while the settings query is still
 * loading; layout readers take this device's values from the same copy so a reload does not draw
 * the stock layout first and then jump. Null once the stored settings have loaded, and elsewhere.
 */
export const LayoutStartupSettingsProvider = StartupSettingsContext.Provider;

const LayoutSuggestionsContext = createContext<LayoutSuggestions>(NO_LAYOUT_SUGGESTIONS);

/**
 * The selected theme's layout suggestions. Without a provider nothing is suggested, so a
 * component rendered on its own resolves every setting from the device alone.
 */
export const LayoutSuggestionsProvider = LayoutSuggestionsContext.Provider;

export function useLayoutSuggestions(): LayoutSuggestions {
  return useContext(LayoutSuggestionsContext);
}

/** A layout setting's resolved value and where it came from; see `resolveLayoutSetting`. */
export function useResolvedLayoutSetting<K extends LayoutSettingKey>(
  key: K,
): ResolvedLayoutSetting<K> {
  // Stored settings are read through a hook that tolerates a missing query provider: layout
  // readers sit in shared rows that are also rendered on their own, and resolve to stock there.
  const stored = useStoredAppSettings();
  const startup = useContext(StartupSettingsContext);
  const device = (stored ?? startup)?.[key] ?? null;
  return resolveLayoutSetting(key, device, useLayoutSuggestions());
}

/**
 * The layout a component should draw for `key`. Every layout choice reads its setting through
 * this hook; no component asks which theme is selected.
 */
export function useLayoutSetting<K extends LayoutSettingKey>(key: K): LayoutSettingWord<K> {
  return useResolvedLayoutSetting(key).value;
}
