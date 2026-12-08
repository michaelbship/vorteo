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
  useMemo,
  useRef,
  useState,
} from "react";
import { UnistylesRuntime } from "react-native-unistyles";
import {
  DEFAULT_THEME_PREFERENCE,
  resolveContentMaxWidth,
  useAppSettings,
  type AppSettings,
} from "@/hooks/use-settings";
import {
  pluginThemeSnapshot,
  rememberPluginThemeHost,
  resolveSelectedPluginTheme,
  usePluginThemeCatalog,
  type PluginThemeOption,
} from "@/plugins/themes";
import { usePluginCatalogStatus } from "@/plugins/registry";
import { useHostRegistryLoaded, useHosts } from "@/runtime/host-runtime";
import {
  PLUGIN_THEME_PREFERENCE,
  THEME_TO_UNISTYLES,
  REGISTERED_THEMES,
  resolveThemeShape,
  themeShapeFor,
} from "@/styles/theme";
import { ThemeShapeContext } from "./shape";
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

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const dataSaver = useDataSaver();
  const { settings, updateSettings, isLoading } = useAppSettings();
  const touch = useVortonTouch();
  useApplyInterfaceZoom();
  const [preview, setPreview] = useState<AppearanceId | null>(null);
  const [previewApplied, setPreviewApplied] = useState(false);
  const systemScheme = useColorScheme();

  useEffect(() => applyVortonWeb(touch), [touch]);
  const compact = useIsCompactFormFactor();
  useEffect(() => applyShellTopChrome(compact), [compact]);
  const [hasAppliedAppearance, setHasAppliedAppearance] = useState(false);
  const lastTransitionTheme = useRef<string | null>(null);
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
  const snapshotHostStatus = usePluginCatalogStatus(settings.pluginThemeSnapshot?.serverId ?? "");
  const hosts = useHosts();
  const hostsLoaded = useHostRegistryLoaded();
  const configuredHosts = useMemo(
    () => (hostsLoaded ? new Set(hosts.map((host) => host.serverId)) : null),
    [hosts, hostsLoaded],
  );
  const selected = useMemo(() => {
    if (settings.theme !== PLUGIN_THEME_PREFERENCE) return null;
    return resolveSelectedPluginTheme({
      pluginThemeId: settings.pluginThemeId,
      snapshot: settings.pluginThemeSnapshot,
      options,
      snapshotHostStatus,
      configuredHosts,
    });
  }, [
    configuredHosts,
    options,
    settings.pluginThemeId,
    settings.pluginThemeSnapshot,
    settings.theme,
    snapshotHostStatus,
  ]);

  // Remember the live selected theme, so the next start paints it before plugins load. A plugin
  // update that changes the theme refreshes the copy.
  useEffect(() => {
    if (isLoading || !selected || !options.includes(selected)) return;
    const next = pluginThemeSnapshot(selected);
    if (JSON.stringify(next) === JSON.stringify(settings.pluginThemeSnapshot)) return;
    void updateSettings({ pluginThemeSnapshot: next });
  }, [isLoading, options, selected, settings.pluginThemeSnapshot, updateSettings]);

  useEffect(() => {
    if (isLoading) return;
    const appearance = {
      contributedTheme: preview ? undefined : selected?.theme,
      touch,
      ...vortonAppearance(
        {
          dataSaver,
          uiFontFamily: settings.uiFontFamily,
          monoFontFamily: settings.monoFontFamily,
          uiBaseFontSize: settings.uiBaseFontSize,
          contentFontSize: settings.contentFontSize,
          codeFontSize: settings.codeFontSize,
          contentMaxWidth: resolveContentMaxWidth({ contentMaxWidth: settings.contentMaxWidth }),
          syntaxTheme: settings.syntaxTheme,
        },
        touch,
      ),
    };
    if (!preview && selected) applyContributedTheme(selected.theme, appearance);
    else applyBuiltInTheme(preview ?? settings.theme);
    applyAppearance(appearance);
    applyShellAppearance(
      preview
        ? REGISTERED_THEMES[UnistylesRuntime.themeName ?? "dark"]
        : (selected?.theme ?? REGISTERED_THEMES[UnistylesRuntime.themeName ?? "dark"]),
      preview === null,
    );
    setPreviewApplied(preview !== null);
    setHasAppliedAppearance(true);
  }, [
    dataSaver,
    isLoading,
    preview,
    touch,
    selected,
    settings.theme,
    settings.uiFontFamily,
    settings.monoFontFamily,
    settings.uiBaseFontSize,
    settings.contentFontSize,
    settings.codeFontSize,
    settings.contentMaxWidth,
    settings.syntaxTheme,
    systemScheme,
  ]);

  const select = useCallback(
    (option: PluginThemeOption) => {
      rememberPluginThemeHost(option);
      void updateSettings({
        theme: PLUGIN_THEME_PREFERENCE,
        pluginThemeId: option.id,
      });
    },
    [updateSettings],
  );
  const value = useMemo(() => ({ options, selected, select }), [options, selected, select]);
  // The same shape the appearance updater writes, for layout math outside stylesheets: the
  // selected plugin theme's, or the built-in appearance's own.
  const authoredShape =
    !preview && selected ? selected.theme.shape : themeShapeFor(preview ?? settings.theme);
  const shape = useMemo(
    () =>
      resolveThemeShape({ shape: authoredShape, touch, uiBaseFontSize: settings.uiBaseFontSize }),
    [authoredShape, touch, settings.uiBaseFontSize],
  );

  // The first settings load changes appearance keys. Mount screens only after applying it
  // so startup does not destroy and recreate an already-visible workspace.
  if (!hasAppliedAppearance) return null;

  return (
    <ThemePreviewActiveContext.Provider value={preview !== null || previewApplied}>
      <ThemePreviewContext.Provider value={setPreview}>
        <ContributedThemesContext.Provider value={value}>
          <ThemeShapeContext.Provider value={shape}>
            <AppearanceSystemBars />
            {children}
            <BootHandoff />
          </ThemeShapeContext.Provider>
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
