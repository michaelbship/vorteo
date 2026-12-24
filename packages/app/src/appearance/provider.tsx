import { BootHandoff } from "./boot-handoff";
import { useDataSaver } from "@/network-preferences";
import { useApplyInterfaceZoom } from "./interface-zoom";
import { vortonAppearance } from "./vorton-appearance";
import { useVortonTouch } from "@/vorton-touch";

import { applyVortonWeb } from "./vorton-web";
import {
  createContext,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { UnistylesRuntime } from "react-native-unistyles";
import {
  DEFAULT_THEME_PREFERENCE,
  resolveContentMaxWidth,
  savePluginThemeSnapshot,
  useAppSettings,
  type AppSettings,
  type PluginThemeSnapshot,
} from "@/hooks/use-settings";
import { readInitialWebAppSettings } from "./initial-settings";
import {
  pluginThemeSnapshot,
  rememberPluginThemeHost,
  resolveSelectedPluginTheme,
  usePluginThemeCatalog,
  type PluginThemeOption,
} from "@/plugins/themes";
import { usePluginCatalogStatus } from "@/plugins/registry";
import { NO_LAYOUT_SUGGESTIONS } from "@/layout-settings/registry";
import {
  LayoutStartupSettingsProvider,
  LayoutSuggestionsProvider,
} from "@/layout-settings/use-layout-setting";
import { useHostRegistryLoaded, useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useShallow } from "zustand/shallow";
import { PLUGIN_THEME_PREFERENCE, THEME_TO_UNISTYLES, REGISTERED_THEMES } from "@/styles/theme";
import { isWeb } from "@/constants/platform";
import { useColorScheme } from "react-native";
import { applyShellAppearance, applyShellTopChrome } from "./apply-shell";
import { useIsCompactFormFactor } from "@/constants/layout";
import { applyAppearance, applyContributedTheme } from "./apply";
import type { AppearanceId } from "@/styles/appearance-catalog";
import { AppearanceSystemBars } from "./system-bars";

export type ThemePreviewTarget = AppearanceId | PluginThemeOption;

interface ContributedThemes {
  options: PluginThemeOption[];
  selected: PluginThemeOption | null;
  select: (option: PluginThemeOption) => Promise<void> | void;
}

const ThemePreviewActiveContext = createContext(false);
export function useThemePreviewActive() {
  return useContext(ThemePreviewActiveContext);
}

/**
 * `value`, held as it was while a hovered theme is previewed. Layout around the theme pills reads
 * it, so a preview never moves the pill out from under the pointer and ends itself.
 */
export function useHeldDuringThemePreview(value: boolean): boolean {
  const previewing = useThemePreviewActive();
  const [settled, setSettled] = useState(value);
  if (!previewing && settled !== value) setSettled(value);
  return previewing ? settled : value;
}

const ThemePreviewContext = createContext<Dispatch<
  SetStateAction<ThemePreviewTarget | null>
> | null>(null);

export function useThemePreview() {
  const preview = useContext(ThemePreviewContext);
  if (!preview) throw new Error("useThemePreview requires AppearanceProvider");
  return preview;
}

const ContributedThemesContext = createContext<ContributedThemes | null>(null);

function applyBuiltInTheme(preference: AppSettings["theme"]): void {
  const builtInPreference =
    preference === PLUGIN_THEME_PREFERENCE ? DEFAULT_THEME_PREFERENCE : preference;
  if (builtInPreference === "auto") {
    UnistylesRuntime.setAdaptiveThemes(true);
    return;
  }

  UnistylesRuntime.setAdaptiveThemes(false);
  UnistylesRuntime.setTheme(THEME_TO_UNISTYLES[builtInPreference]);
}

type AppearanceSettingsFields = Pick<
  AppSettings,
  | "theme"
  | "uiFontFamily"
  | "monoFontFamily"
  | "uiBaseFontSize"
  | "contentFontSize"
  | "codeFontSize"
  | "contentMaxWidth"
  | "syntaxTheme"
>;

interface ResolvedAppearanceInput {
  settings: AppearanceSettingsFields;
  dataSaver: boolean;
  touch: boolean;
  preview: ThemePreviewTarget | null;
  selected: PluginThemeOption | null;
}

function applyResolvedAppearance(input: ResolvedAppearanceInput): void {
  const previewPlugin = input.preview && typeof input.preview === "object" ? input.preview : null;
  const previewBuiltin = typeof input.preview === "string" ? input.preview : null;
  const activePlugin = previewPlugin ?? (previewBuiltin ? null : input.selected);
  const appearance = {
    contributedTheme: activePlugin?.theme,
    touch: input.touch,
    ...vortonAppearance(
      {
        dataSaver: input.dataSaver,
        uiFontFamily: input.settings.uiFontFamily,
        monoFontFamily: input.settings.monoFontFamily,
        uiBaseFontSize: input.settings.uiBaseFontSize,
        contentFontSize: input.settings.contentFontSize,
        codeFontSize: input.settings.codeFontSize,
        contentMaxWidth: resolveContentMaxWidth({
          contentMaxWidth: input.settings.contentMaxWidth,
        }),
        syntaxTheme: input.settings.syntaxTheme,
      },
      input.touch,
    ),
  };
  if (activePlugin) applyContributedTheme(activePlugin.theme, appearance);
  else applyBuiltInTheme(previewBuiltin ?? input.settings.theme);
  applyAppearance(appearance);
  applyShellAppearance(
    activePlugin ? activePlugin.theme : REGISTERED_THEMES[UnistylesRuntime.themeName ?? "dark"],
    input.preview === null,
  );
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const dataSaver = useDataSaver();
  const { settings, updateSettings, isLoading } = useAppSettings();
  const touch = useVortonTouch();
  useApplyInterfaceZoom();
  const [preview, setPreview] = useState<ThemePreviewTarget | null>(null);
  const [previewApplied, setPreviewApplied] = useState(false);
  const systemScheme = useColorScheme();
  const [initialWebSettings] = useState<AppSettings | null>(() =>
    isWeb ? readInitialWebAppSettings() : null,
  );
  const effectiveSettings = isLoading && initialWebSettings ? initialWebSettings : settings;
  // Layout readers take this device's values from the same startup copy until the stored
  // settings load, so the first frame's layout matches the one drawn after the load.
  const startupSettings = isLoading ? initialWebSettings : null;

  useEffect(() => applyVortonWeb(touch), [touch]);
  const compact = useIsCompactFormFactor();
  useEffect(() => applyShellTopChrome(compact), [compact]);
  const [hasAppliedAppearance, setHasAppliedAppearance] = useState(
    () => initialWebSettings !== null,
  );
  const initialThemeKey =
    initialWebSettings?.theme === PLUGIN_THEME_PREFERENCE
      ? (initialWebSettings.pluginThemeId ?? initialWebSettings.theme)
      : (initialWebSettings?.theme ?? null);
  const lastTransitionTheme = useRef<string | null>(initialThemeKey);
  useEffect(() => {
    if (isLoading || !isWeb) return;
    let next: string;
    if (preview !== null) {
      next = typeof preview === "string" ? preview : preview.id;
    } else if (settings.theme === PLUGIN_THEME_PREFERENCE) {
      next = settings.pluginThemeId ?? settings.theme;
    } else {
      next = settings.theme;
    }
    const previous = lastTransitionTheme.current;
    lastTransitionTheme.current = next;
    if (
      previous === null ||
      previous === next ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const root = document.getElementById("root");
    const animation = root?.animate?.(
      [
        { filter: "blur(1.5px)", opacity: 0.94 },
        { filter: "blur(0px)", opacity: 1 },
      ],
      { duration: 180, easing: "ease-out" },
    );
    return () => animation?.cancel();
  }, [isLoading, preview, settings.pluginThemeId, settings.theme]);

  const options = usePluginThemeCatalog();
  const snapshotHostStatus = usePluginCatalogStatus(
    effectiveSettings.pluginThemeSnapshot?.serverId ?? "",
  );
  const hosts = useHosts();
  const hostsLoaded = useHostRegistryLoaded();
  const configuredHosts = useMemo(
    () => (hostsLoaded ? new Set(hosts.map((host) => host.serverId)) : null),
    [hosts, hostsLoaded],
  );
  // Flat strings, so the shallow comparison sees equal values as equal between renders.
  const versionEntries = useSessionStore(
    useShallow((state) =>
      Object.keys(state.sessions)
        .sort()
        .map((serverId) => `${serverId}\n${state.sessions[serverId]?.serverInfo?.version ?? ""}`),
    ),
  );
  const hostVersions = useMemo(
    () =>
      new Map(
        versionEntries.map((entry) => {
          const [serverId = "", version = ""] = entry.split("\n");
          return [serverId, version || null] as const;
        }),
      ),
    [versionEntries],
  );
  const resolution = useMemo(() => {
    if (effectiveSettings.theme !== PLUGIN_THEME_PREFERENCE) return null;
    return resolveSelectedPluginTheme({
      pluginThemeId: effectiveSettings.pluginThemeId,
      snapshot: effectiveSettings.pluginThemeSnapshot,
      options,
      snapshotHostStatus,
      configuredHosts,
      hostVersions,
    });
  }, [
    configuredHosts,
    effectiveSettings.pluginThemeId,
    effectiveSettings.pluginThemeSnapshot,
    effectiveSettings.theme,
    hostVersions,
    options,
    snapshotHostStatus,
  ]);
  const selected = resolution?.option ?? null;
  const discardSnapshot = resolution?.discardSnapshot ?? false;

  // Remember the live selected theme, so the next start paints it before plugins load; a plugin
  // update that changes the theme refreshes the copy. Clear a copy that can never stand in again.
  // A value whose write failed is not attempted again this session, so a failing storage write is
  // not retried in a loop. A saved or skipped value is forgotten: it changes no dependency, so it
  // cannot loop, and a later change may make it worth saving again.
  const queryClient = useQueryClient();
  const attemptedSnapshot = useRef<string | null>(null);
  const themeId = settings.pluginThemeId;
  useEffect(() => {
    if (isLoading || !themeId) return;
    let next: PluginThemeSnapshot | null;
    if (selected && options.includes(selected)) {
      next = pluginThemeSnapshot(selected, hostVersions.get(selected.serverId) ?? null);
    } else if (discardSnapshot) {
      next = null;
    } else {
      return;
    }
    const key = JSON.stringify(next);
    if (key === JSON.stringify(settings.pluginThemeSnapshot)) return;
    if (key === attemptedSnapshot.current) return;
    attemptedSnapshot.current = key;
    savePluginThemeSnapshot({ queryClient, themeId, snapshot: next })
      .then(() => {
        if (attemptedSnapshot.current === key) {
          attemptedSnapshot.current = null;
        }
        return undefined;
      })
      .catch((error: unknown) => {
        console.warn("[Appearance] Could not remember the plugin theme for startup:", error);
      });
  }, [
    discardSnapshot,
    hostVersions,
    isLoading,
    options,
    queryClient,
    selected,
    settings.pluginThemeSnapshot,
    themeId,
  ]);

  // Apply appearance in pre-paint commit (never during render) so retried/abandoned renders
  // never mutate globals, while web still seeds Render 1 synchronously and reconciles when
  // async settings finish loading.
  useLayoutEffect(() => {
    if (isLoading && !initialWebSettings) return;
    applyResolvedAppearance({
      settings: {
        theme: effectiveSettings.theme,
        uiFontFamily: effectiveSettings.uiFontFamily,
        monoFontFamily: effectiveSettings.monoFontFamily,
        uiBaseFontSize: effectiveSettings.uiBaseFontSize,
        contentFontSize: effectiveSettings.contentFontSize,
        codeFontSize: effectiveSettings.codeFontSize,
        contentMaxWidth: effectiveSettings.contentMaxWidth,
        syntaxTheme: effectiveSettings.syntaxTheme,
      },
      dataSaver,
      touch,
      preview,
      selected,
    });
    if (!isLoading) {
      setPreviewApplied(preview !== null);
      setHasAppliedAppearance(true);
    }
  }, [
    dataSaver,
    effectiveSettings.codeFontSize,
    effectiveSettings.contentFontSize,
    effectiveSettings.contentMaxWidth,
    effectiveSettings.monoFontFamily,
    effectiveSettings.syntaxTheme,
    effectiveSettings.theme,
    effectiveSettings.uiBaseFontSize,
    effectiveSettings.uiFontFamily,
    initialWebSettings,
    isLoading,
    preview,
    selected,
    systemScheme,
    touch,
  ]);

  const select = useCallback(
    (option: PluginThemeOption) => {
      rememberPluginThemeHost(option);
      // Save the copy with the selection in one write, so a reload right after picking a theme
      // already has it; the background write-back only refreshes or clears it later.
      return updateSettings({
        theme: PLUGIN_THEME_PREFERENCE,
        pluginThemeId: option.id,
        pluginThemeSnapshot: pluginThemeSnapshot(option, hostVersions.get(option.serverId) ?? null),
      });
    },
    [hostVersions, updateSettings],
  );
  const value = useMemo(() => ({ options, selected, select }), [options, selected, select]);
  // The selected theme's layout suggestions, from the live theme or its remembered copy, so the
  // layout is right from the first frame. Previewing another theme does not change them.
  const layoutSuggestions = selected?.contribution.layout ?? NO_LAYOUT_SUGGESTIONS;

  // The first settings load changes appearance keys. Mount screens only after applying it
  // so startup does not destroy and recreate an already-visible workspace.
  if (!hasAppliedAppearance) return null;

  return (
    <ThemePreviewActiveContext.Provider value={preview !== null || previewApplied}>
      <ThemePreviewContext.Provider value={setPreview}>
        <ContributedThemesContext.Provider value={value}>
          <LayoutStartupSettingsProvider value={startupSettings}>
            <LayoutSuggestionsProvider value={layoutSuggestions}>
              <AppearanceSystemBars />
              {children}
              <BootHandoff />
            </LayoutSuggestionsProvider>
          </LayoutStartupSettingsProvider>
        </ContributedThemesContext.Provider>
      </ThemePreviewContext.Provider>
    </ThemePreviewActiveContext.Provider>
  );
}

export function useContributedThemes(): ContributedThemes {
  const themes = useContext(ContributedThemesContext);
  if (themes === null) throw new Error("useContributedThemes requires AppearanceProvider");
  return themes;
}
