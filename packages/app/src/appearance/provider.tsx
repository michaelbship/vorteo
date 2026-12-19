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
  APP_SETTINGS_KEY,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_THEME_PREFERENCE,
  resolveContentMaxWidth,
  savePluginThemeSnapshot,
  useAppSettings,
  type AppSettings,
  type PluginThemeSnapshot,
} from "@/hooks/use-settings";
import { normalizeAppSettings } from "@/hooks/use-settings/storage";
import { readItemSync } from "@/storage/app-storage";
import {
  pluginThemeSnapshot,
  rememberPluginThemeHost,
  resolveSelectedPluginTheme,
  usePluginThemeCatalog,
  type PluginThemeOption,
} from "@/plugins/themes";
import { usePluginCatalogStatus } from "@/plugins/registry";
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

interface ContributedThemes {
  options: PluginThemeOption[];
  selected: PluginThemeOption | null;
  select: (option: PluginThemeOption) => void;
}

const ThemePreviewActiveContext = createContext(false);
export function useThemePreviewActive() {
  return useContext(ThemePreviewActiveContext);
}

const ThemePreviewContext = createContext<Dispatch<SetStateAction<AppearanceId | null>> | null>(
  null,
);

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

function readWebStorageItem(
  key: string,
  storage?: Pick<Storage, "getItem"> | null,
): string | null | undefined {
  if (storage !== undefined) {
    return storage ? storage.getItem(key) : undefined;
  }
  if (!isWeb || typeof window === "undefined") return undefined;
  // The same demo-aware synchronous read the saved language uses at startup.
  return readItemSync(key);
}

/**
 * Synchronously reads saved app appearance settings on web so Render 1 can apply the saved
 * theme and mount children (including HostRuntimeBootstrapProvider) without waiting for an
 * async storage query round-trip.
 */
export function readInitialWebAppSettings(
  storage?: Pick<Storage, "getItem"> | null,
): AppSettings | null {
  try {
    const raw = readWebStorageItem(APP_SETTINGS_KEY, storage);
    if (raw === undefined) return null;
    if (raw === null) return DEFAULT_CLIENT_SETTINGS;
    return normalizeAppSettings(JSON.parse(raw));
  } catch {
    return DEFAULT_CLIENT_SETTINGS;
  }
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

function applyResolvedAppearance(input: {
  settings: AppearanceSettingsFields;
  dataSaver: boolean;
  touch: boolean;
  preview: AppearanceId | null;
  selected: PluginThemeOption | null;
}): void {
  const appearance = {
    contributedTheme: input.preview ? undefined : input.selected?.theme,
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
  if (!input.preview && input.selected) applyContributedTheme(input.selected.theme, appearance);
  else applyBuiltInTheme(input.preview ?? input.settings.theme);
  applyAppearance(appearance);
  applyShellAppearance(
    input.preview
      ? REGISTERED_THEMES[UnistylesRuntime.themeName ?? "dark"]
      : (input.selected?.theme ?? REGISTERED_THEMES[UnistylesRuntime.themeName ?? "dark"]),
    input.preview === null,
  );
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const dataSaver = useDataSaver();
  const { settings, updateSettings, isLoading } = useAppSettings();
  const touch = useVortonTouch();
  useApplyInterfaceZoom();
  const [preview, setPreview] = useState<AppearanceId | null>(null);
  const [previewApplied, setPreviewApplied] = useState(false);
  const systemScheme = useColorScheme();
  const [initialWebSettings] = useState<AppSettings | null>(() =>
    isWeb ? readInitialWebAppSettings() : null,
  );
  const effectiveSettings = isLoading && initialWebSettings ? initialWebSettings : settings;

  useEffect(() => applyVortonWeb(touch), [touch]);
  const compact = useIsCompactFormFactor();
  useEffect(() => applyShellTopChrome(compact), [compact]);
  const [hasAppliedAppearance, setHasAppliedAppearance] = useState(
    () => initialWebSettings !== null,
  );
  const lastTransitionTheme = useRef<string | null>(initialWebSettings?.theme ?? null);
  useEffect(() => {
    if (isLoading || !isWeb) return;
    const next = preview ?? settings.theme;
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
  }, [isLoading, preview, settings.theme]);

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
      void updateSettings({
        theme: PLUGIN_THEME_PREFERENCE,
        pluginThemeId: option.id,
        pluginThemeSnapshot: pluginThemeSnapshot(option, hostVersions.get(option.serverId) ?? null),
      });
    },
    [hostVersions, updateSettings],
  );
  const value = useMemo(() => ({ options, selected, select }), [options, selected, select]);

  // The first settings load changes appearance keys. Mount screens only after applying it
  // so startup does not destroy and recreate an already-visible workspace.
  if (!hasAppliedAppearance) return null;

  return (
    <ThemePreviewActiveContext.Provider value={preview !== null || previewApplied}>
      <ThemePreviewContext.Provider value={setPreview}>
        <ContributedThemesContext.Provider value={value}>
          <AppearanceSystemBars />
          {children}
          <BootHandoff />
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
