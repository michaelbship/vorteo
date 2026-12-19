import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_SETTINGS_KEY, DEFAULT_CLIENT_SETTINGS, type AppSettings } from "@/hooks/use-settings";
import { THEME_TO_UNISTYLES } from "@/styles/theme";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const applyAppearanceMock = vi.fn();
const applyContributedThemeMock = vi.fn();
const applyShellAppearanceMock = vi.fn();
const setThemeMock = vi.fn();
const setAdaptiveThemesMock = vi.fn();
const resolveSelectedPluginThemeMock = vi.fn();
let currentAppSettingsState: {
  settings: AppSettings;
  updateSettings: ReturnType<typeof vi.fn>;
  isLoading: boolean;
} = {
  settings: DEFAULT_CLIENT_SETTINGS,
  updateSettings: vi.fn(),
  isLoading: true,
};

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    useColorScheme: () => "dark",
  };
});
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueryClient: () => ({}),
  };
});
vi.mock("react-native-unistyles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-unistyles")>();
  return {
    ...actual,
    UnistylesRuntime: {
      themeName: "dark",
      setTheme: (...args: unknown[]) => setThemeMock(...args),
      setAdaptiveThemes: (...args: unknown[]) => setAdaptiveThemesMock(...args),
    },
  };
});
vi.mock("@/constants/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/platform")>();
  return {
    ...actual,
    isWeb: true,
  };
});
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
}));
vi.mock("@/network-preferences", () => ({
  useDataSaver: () => false,
}));
vi.mock("@/vorton-touch", () => ({
  useVortonTouch: () => false,
}));
vi.mock("./interface-zoom", () => ({
  useApplyInterfaceZoom: () => {},
}));
vi.mock("./vorton-web", () => ({
  applyVortonWeb: () => () => {},
}));
vi.mock("./apply-shell", () => ({
  applyShellAppearance: (...args: unknown[]) => applyShellAppearanceMock(...args),
  applyShellTopChrome: () => () => {},
}));
vi.mock("./apply", () => ({
  applyAppearance: (...args: unknown[]) => applyAppearanceMock(...args),
  applyContributedTheme: (...args: unknown[]) => applyContributedThemeMock(...args),
}));
vi.mock("./boot-handoff", () => ({
  BootHandoff: () => null,
}));
vi.mock("./system-bars", () => ({
  AppearanceSystemBars: () => null,
}));
vi.mock("@/demo/mode", () => ({
  isDemoSession: () => false,
}));
vi.mock("@/demo/preview", () => ({
  isIsolatedDemoPreview: false,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [],
  useHostRegistryLoaded: () => false,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: { sessions: Record<string, unknown> }) => unknown) =>
    selector({ sessions: {} }),
}));
vi.mock("@/plugins/registry", () => ({
  usePluginCatalogStatus: () => "idle",
}));
vi.mock("@/plugins/themes", () => ({
  usePluginThemeCatalog: () => [],
  resolveSelectedPluginTheme: (...args: unknown[]) => resolveSelectedPluginThemeMock(...args),
  pluginThemeSnapshot: () => null,
  rememberPluginThemeHost: () => {},
}));
vi.mock("@/hooks/use-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-settings")>();
  return {
    ...actual,
    useAppSettings: () => currentAppSettingsState,
  };
});

import { AppearanceProvider, readInitialWebAppSettings } from "./provider";

describe("web startup appearance and boot curtain", () => {
  const storageValues = new Map<string, string>();

  beforeEach(() => {
    storageValues.clear();
    applyAppearanceMock.mockReset();
    applyContributedThemeMock.mockReset();
    applyShellAppearanceMock.mockReset();
    setThemeMock.mockReset();
    setAdaptiveThemesMock.mockReset();
    resolveSelectedPluginThemeMock.mockReset().mockReturnValue(null);
    currentAppSettingsState = {
      settings: DEFAULT_CLIENT_SETTINGS,
      updateSettings: vi.fn(),
      isLoading: true,
    };
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => storageValues.get(key) ?? null,
      },
      sessionStorage: {
        getItem: () => null,
      },
      matchMedia: () => ({ matches: true }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("readInitialWebAppSettings synchronously parses saved web appearance settings", () => {
    const store = new Map<string, string>([
      [
        APP_SETTINGS_KEY,
        JSON.stringify({
          theme: "starship-light",
          uiBaseFontSize: 15,
        }),
      ],
    ]);
    const settings = readInitialWebAppSettings({
      getItem: (key) => store.get(key) ?? null,
    });
    expect(settings).not.toBeNull();
    expect(settings?.theme).toBe("starship-light");
    expect(settings?.uiBaseFontSize).toBe(15);
  });

  it("readInitialWebAppSettings falls back to defaults for empty or corrupt storage", () => {
    const empty = readInitialWebAppSettings({ getItem: () => null });
    expect(empty?.theme).toBe(DEFAULT_CLIENT_SETTINGS.theme);

    const corrupt = readInitialWebAppSettings({ getItem: () => "{not-json" });
    expect(corrupt?.theme).toBe(DEFAULT_CLIENT_SETTINGS.theme);
  });

  it("mounts children on Render 1 while deferring global appearance mutations to pre-paint commit, supports saved plugin theme snapshots, and reconciles async settings overrides", async () => {
    const savedPluginTheme = {
      id: "plugin:solar",
      label: "Solar",
      serverId: "host-1",
      theme: { colors: { background: "#101010" } },
    };
    resolveSelectedPluginThemeMock.mockImplementation((input: { pluginThemeId: string | null }) =>
      input.pluginThemeId === "plugin:solar"
        ? { option: savedPluginTheme, discardSnapshot: false }
        : null,
    );
    storageValues.set(
      APP_SETTINGS_KEY,
      JSON.stringify({
        theme: "plugin",
        pluginThemeId: "plugin:solar",
        pluginThemeSnapshot: {
          serverId: "host-1",
          id: "plugin:solar",
          label: "Solar",
          theme: savedPluginTheme.theme,
          hostVersion: "1.0.0",
        },
        uiBaseFontSize: 15,
      }),
    );

    let childMountedDuringLoading = false;
    let mutationsDuringRender = -1;
    function ChildProbe() {
      if (currentAppSettingsState.isLoading) {
        childMountedDuringLoading = true;
        mutationsDuringRender = applyAppearanceMock.mock.calls.length;
      }
      return null;
    }

    let renderer: TestRenderer.ReactTestRenderer | null = null;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(AppearanceProvider, null, React.createElement(ChildProbe)),
      );
    });

    // Render 1 mounted children immediately while settings were still loading, with ZERO render-body mutations.
    expect(childMountedDuringLoading).toBe(true);
    expect(mutationsDuringRender).toBe(0);
    // Pre-paint commit applied the saved plugin theme snapshot.
    expect(applyContributedThemeMock).toHaveBeenCalledTimes(1);
    expect(applyContributedThemeMock).toHaveBeenCalledWith(
      savedPluginTheme.theme,
      expect.objectContaining({ contributedTheme: savedPluginTheme.theme }),
    );
    expect(applyAppearanceMock).toHaveBeenCalledTimes(1);
    expect(applyShellAppearanceMock).toHaveBeenCalledTimes(1);

    // Async settings resolve with a different built-in theme -> overrides the sync seed cleanly.
    currentAppSettingsState = {
      ...currentAppSettingsState,
      isLoading: false,
      settings: {
        ...DEFAULT_CLIENT_SETTINGS,
        theme: "starship-light",
        uiBaseFontSize: 16,
      },
    };
    await act(async () => {
      renderer!.update(
        React.createElement(AppearanceProvider, null, React.createElement(ChildProbe)),
      );
    });

    expect(setThemeMock).toHaveBeenCalledWith(THEME_TO_UNISTYLES["starship-light"]);
    expect(applyAppearanceMock).toHaveBeenCalledTimes(2);
    expect(applyShellAppearanceMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      renderer?.unmount();
    });
  });

  it("index.html removes #boot-overlay immediately on __vorteoFinishBoot without a 350ms fade while preserving the BootHandoff style probe", () => {
    const htmlPath = fileURLToPath(new URL("../../public/index.html", import.meta.url));
    const html = readFileSync(htmlPath, "utf8");
    expect(html).toContain('window.addEventListener("vorteo-boot-styles", bootStyleStatus)');
    expect(html).toContain("window.__vorteoFinishBoot = function ()");
    expect(html).toContain("overlay.remove();");
    expect(html).not.toContain("duration: 350");

    const handoffPath = fileURLToPath(new URL("./boot-handoff.web.tsx", import.meta.url));
    const handoff = readFileSync(handoffPath, "utf8");
    expect(handoff).toContain("vorteo-boot-style-probe");
    expect(handoff).toContain("stylesApplied()");
    expect(handoff).toContain("__vorteoFinishBoot");
  });
});
