import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { QueryClient } from "@tanstack/react-query";
import type { PluginThemeContribution } from "@getpaseo/plugin";
import { describe, expect, it, vi } from "vitest";
import { darkTheme, lightTheme } from "@/styles/theme";
import {
  collectPluginThemes,
  parsePluginThemeContribution,
  rememberPluginThemeHost,
} from "./themes";
import { createMarkdownStyles } from "@/components/markdown/styles";
import { toPluginTheme } from "./theme";
import type { InstalledPlugin } from "./types";

const MOCHA: PluginThemeContribution = {
  id: "mocha",
  name: "Catppuccin Mocha",
  appearance: "dark",
  colors: {
    background: "#1e1e2e",
    foreground: "#cdd6f4",
    raised: "#313244",
    control: "#45475a",
    border: "#45475a",
    accent: "#cba6f7",
    mutedForeground: "#a6adc8",
    ring: "#6c7086",
  },
};

const MOCHA_FORK: PluginThemeContribution = {
  ...MOCHA,
  colors: { ...MOCHA.colors, background: "#11111b", accent: "#f5c2e7" },
};

const LATTE: PluginThemeContribution = {
  id: "latte",
  name: "Catppuccin Latte",
  appearance: "light",
  colors: {
    background: "#eff1f5",
    foreground: "#4c4f69",
    raised: "#e6e9ef",
    control: "#dce0e8",
    border: "#ccd0da",
    accent: "#8839ef",
    mutedForeground: "#6c6f85",
    ring: "#9ca0b0",
  },
};

function installed(serverId: string, themes: PluginThemeContribution[]): InstalledPlugin {
  return {
    id: "catppuccin",
    cleanup: () => undefined,
    serverId,
    clientBundle: serverId,
    lifetime: new AbortController(),
    locale: "en",
    i18n: new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} }),
    queryClient: new QueryClient(),
    paseo: {} as InstalledPlugin["paseo"],
    invoke: async () => undefined,
    subscribe: () => {
      throw new Error("Subscriptions are not used here");
    },
    settingsScreens: [],
    surfaces: [],
    sidebarItems: { header: [], footer: [] },
    legacySidebarItems: [],
    filePanels: [],
    workspacePanels: [],
    commandCenterItems: [],
    clientSlashCommands: [],
    attachmentSources: [],
    themes,
    timelineTransformers: [],
    timelineRenderers: [],
  };
}

describe("toPluginTheme", () => {
  it("maps the app theme into the plugin color tokens", () => {
    expect(toPluginTheme(lightTheme)).toEqual({
      colors: {
        surface0: lightTheme.colors.surface0,
        surface1: lightTheme.colors.surface1,
        surface2: lightTheme.colors.surface2,
        border: lightTheme.colors.border,
        foreground: lightTheme.colors.foreground,
        foregroundMuted: lightTheme.colors.foregroundMuted,
        accent: lightTheme.colors.accent,
        accentForeground: lightTheme.colors.accentForeground,
        statusSuccess: lightTheme.colors.statusSuccess,
        statusWarning: lightTheme.colors.statusWarning,
        statusDanger: lightTheme.colors.statusDanger,
      },
    });
  });
});

describe("plugin theme palettes", () => {
  it("expands a contributed palette onto the semantic and terminal tokens", () => {
    const option = collectPluginThemes([installed("host-a", [MOCHA])], new Set(["host-a"]))[0];
    const theme = option.theme;

    expect(theme.colorScheme).toBe("dark");
    expect(theme.colors).toMatchObject({
      surface0: "#1e1e2e",
      surface1: "#313244",
      surface2: "#45475a",
      surfaceSidebar: "#1e1e2e",
      foreground: "#cdd6f4",
      foregroundMuted: "#a6adc8",
      border: "#45475a",
      accent: "#cba6f7",
      accentBright: "#cba6f7",
      accentForeground: "#1e1e2e",
      ring: "#6c7086",
      terminal: {
        background: "#1e1e2e",
        foreground: "#cdd6f4",
        cursor: "#cdd6f4",
        cursorAccent: "#1e1e2e",
        black: "#45475a",
        brightBlack: "#6c7086",
      },
    });
  });

  it("carries the accent on the foreground when no accent is given", () => {
    const { accent: _accent, ...colors } = MOCHA.colors;
    const contribution = { ...MOCHA, colors };
    const theme = collectPluginThemes([installed("host-a", [contribution])], new Set(["host-a"]))[0]
      .theme;

    expect(theme.colors.accent).toBe("#cdd6f4");
    expect(theme.colors.accentBright).toBe("#cdd6f4");
  });

  // The primary button's hover sits under `accentForeground`; `accentHover` lets a theme give it a
  // fill without moving the dark themes' accent text, which `accentBright` also drives.
  it("maps accentHover to the primary hover token, falling back to accentBright", () => {
    const hosts = new Set(["host-a"]);
    const plain = collectPluginThemes([installed("host-a", [MOCHA])], hosts)[0].theme;
    expect(plain.colors.accentHover).toBe(plain.colors.accentBright);

    const hover = "#2a7f55";
    // Through the parser `addTheme` uses, so a schema that dropped the field would fail here.
    const { colors } = parsePluginThemeContribution({
      ...MOCHA,
      colors: { ...MOCHA.colors, accentHover: hover },
    });
    const withHover = { ...MOCHA, colors };
    const theme = collectPluginThemes([installed("host-a", [withHover])], hosts)[0].theme;
    expect(theme.colors.accentHover).toBe(hover);
    expect(theme.colors.accentBright).toBe(plain.colors.accentBright);
  });

  it("keeps the status and syntax tokens the built-in dark themes use", () => {
    const theme = collectPluginThemes([installed("host-a", [MOCHA])], new Set(["host-a"]))[0].theme;

    expect(theme.colors.statusDanger).toBe(darkTheme.colors.statusDanger);
    expect(theme.colors.syntax).toEqual(darkTheme.colors.syntax);
  });

  it("keeps a plain palette's defaults, and colored marks follow the theme's status family", () => {
    const hosts = new Set(["host-a"]);
    const plain = collectPluginThemes([installed("host-a", [MOCHA])], hosts)[0].theme;
    expect(plain.colors.footnoteDanger).toBe(plain.colors.foregroundExtraMuted);
    expect(plain.fontFamily.ui).toBe(darkTheme.fontFamily.ui);

    const colored: PluginThemeContribution = {
      ...MOCHA,
      status: { success: "#a6e3a1", danger: "#f38ba8", warning: "#f9e2af", merged: "#cba6f7" },
      statusMarks: "colored",
    };
    const theme = collectPluginThemes([installed("host-a", [colored])], hosts)[0].theme;
    expect(theme.colors.footnoteDanger).toBe(theme.colors.statusDanger);
  });

  // `selection` tints the selected sidebar row and the active tab; `panel` is the cards' surface.
  // Left out, each keeps the colour the theme had before.
  it("keeps today's selection and panel colours unless a theme sets them", () => {
    const hosts = new Set(["host-a"]);
    const plain = collectPluginThemes([installed("host-a", [MOCHA])], hosts)[0].theme;
    expect(plain.colors.surfaceSelectedTab).toBe(plain.colors.surface2);
    expect(plain.colors.surfacePanel).toBe(plain.colors.surfaceSidebar);

    const tinted: PluginThemeContribution = {
      ...MOCHA,
      colors: { ...MOCHA.colors, selection: "#2f3a33", panel: "#26283a" },
    };
    const theme = collectPluginThemes([installed("host-a", [tinted])], hosts)[0].theme;
    expect([theme.colors.surfaceSidebarSelected, theme.colors.surfaceSelectedTab]).toEqual([
      "#2f3a33",
      "#2f3a33",
    ]);
    expect(theme.colors.surfacePanel).toBe("#26283a");
  });

  // Every installed theme is built while the app renders, selected or not, so a theme that
  // cannot build must not take the interface down with it.
  it("builds every hex form the schema accepts, and a theme that cannot build fails only itself", () => {
    const hexForms: PluginThemeContribution = {
      ...MOCHA,
      id: "hex-forms",
      colors: {
        ...MOCHA.colors,
        foreground: "#cdd6f4ff",
        border: "#313244ff",
        accent: "#cba6f7ff",
      },
      status: { success: "#0f0", danger: "#f38ba8ff", warning: "#f9e2af", merged: "#cba6f7" },
    };
    expect(() => parsePluginThemeContribution(hexForms)).not.toThrow();
    const broken = { ...MOCHA, id: "broken", colors: { ...MOCHA.colors, border: "not a color" } };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const themes = collectPluginThemes(
        [installed("host-a", [hexForms, broken, MOCHA])],
        new Set(["host-a"]),
      );
      expect(themes.map((option) => option.id)).toEqual([
        "catppuccin/theme/hex-forms",
        "catppuccin/theme/mocha",
      ]);
      // Badge tints are the status color with alpha appended, whatever hex form it came in.
      const { statusSuccessTint, statusDangerTint } = themes[0].theme.colors;
      expect([statusSuccessTint, statusDangerTint]).toEqual([
        expect.stringMatching(/^#[0-9a-f]{8}$/i),
        expect.stringMatching(/^#[0-9a-f]{8}$/i),
      ]);
      // Blockquotes add 80% alpha to the foreground; the result must still be a valid colour.
      const { markdownStyle } = createMarkdownStyles(themes[0].theme, { blockGap: 8 });
      expect(markdownStyle.blockquote?.color).toMatch(/^#[0-9a-f]{8}$/i);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("takes a compact shape within bounds and fills what it leaves out", () => {
    const compact = {
      sidebarControlHeight: 24,
      headerHeight: 36,
      splitButtonHeight: 26,
      tabHeight: 28,
    };
    expect(parsePluginThemeContribution({ ...MOCHA, shape: compact }).shape).toEqual(compact);
    for (const shape of [
      { sidebarControlHeight: 10 },
      { sidebarControlHeight: 60 },
      { headerHeight: 26 },
      { headerHeight: 30, sidebarControlHeight: 32 },
    ]) {
      expect(
        () => parsePluginThemeContribution({ ...MOCHA, shape }),
        JSON.stringify(shape),
      ).toThrow();
    }

    // A field present but undefined keeps its default instead of reaching the tab layout as NaN.
    const { shape: sparseShape } = parsePluginThemeContribution({
      ...MOCHA,
      shape: { tabHeight: 28, tabContentGap: undefined },
    });
    const sparse = { ...MOCHA, shape: sparseShape };
    const theme = collectPluginThemes([installed("host-a", [sparse])], new Set(["host-a"]))[0]
      .theme;
    expect(theme.shape.tabHeight).toBe(28);
    expect(theme.shape.tabContentGap).toBe(darkTheme.shape.tabContentGap);
  });

  it("loads a theme written for a newer Vorteo, dropping the fields it does not know", () => {
    const parsed = parsePluginThemeContribution({
      ...MOCHA,
      colors: { ...MOCHA.colors, futureTone: "#000000" },
      status: {
        success: "#a6e3a1",
        danger: "#f38ba8",
        warning: "#f9e2af",
        merged: "#cba6f7",
        info: "#89b4fa",
      },
      futureField: { anything: true },
    });
    expect(parsed).not.toHaveProperty("futureField");
    expect(parsed.colors).not.toHaveProperty("futureTone");
    expect(parsed.status).not.toHaveProperty("info");
  });

  it("derives a complete light theme from the same palette contract", () => {
    const theme = collectPluginThemes([installed("host-a", [LATTE])], new Set(["host-a"]))[0].theme;

    expect(theme.colorScheme).toBe("light");
    expect(theme.colors).toMatchObject({
      surface0: "#eff1f5",
      surface1: "#e6e9ef",
      surface2: "#dce0e8",
      surfaceSidebar: "#dce0e8",
      foreground: "#4c4f69",
      border: "#ccd0da",
      accent: "#8839ef",
      ring: "#9ca0b0",
      terminal: {
        background: "#eff1f5",
        foreground: "#4c4f69",
        black: "#4c4f69",
      },
    });
    expect(theme.colors.statusDanger).toBe(lightTheme.colors.statusDanger);
    expect(theme.colors.syntax).toEqual(lightTheme.colors.syntax);
  });
});

const SUPPORTED = new Set(["host-a", "host-b", "host-z"]);

describe("collectPluginThemes", () => {
  it("coalesces the same contribution across hosts", () => {
    const options = collectPluginThemes(
      [installed("host-a", [MOCHA]), installed("host-b", [MOCHA])],
      new Set(["host-a", "host-b"]),
    );

    expect(options.map((option) => option.id)).toEqual(["catppuccin/theme/mocha"]);
  });

  // COMPAT(pluginThemes): a daemon without the capability keeps `addTheme` in the server bundle
  // it compiles, so its themes are not offered at all.
  it("drops themes from a host that predates the pluginThemes capability", () => {
    expect(collectPluginThemes([installed("old-host", [MOCHA])], new Set())).toEqual([]);
  });

  it("keeps themes from the supported host when one peer is too old", () => {
    const options = collectPluginThemes(
      [installed("new-host", [MOCHA]), installed("old-host", [MOCHA])],
      new Set(["new-host"]),
    );

    expect(options.map((option) => option.id)).toEqual(["catppuccin/theme/mocha"]);
  });

  // Two hosts, same plugin and theme id, different palettes. The picked host has to survive a peer
  // connecting or dropping, or the app repaints with no settings change. The remembered host is
  // module state, so this runs the whole sequence in one test rather than leaning on test order.
  it("pins the palette to the picked host across peer connect and disconnect", () => {
    const bothHosts = () =>
      collectPluginThemes(
        [installed("host-a", [MOCHA]), installed("host-z", [MOCHA_FORK])],
        SUPPORTED,
      );

    const beforePick = bothHosts();
    expect(beforePick).toHaveLength(1);
    expect(beforePick[0]?.serverId).toBe("host-a");
    expect(beforePick[0]?.theme.colors.surface0).toBe("#1e1e2e");

    const onlyHostZ = collectPluginThemes([installed("host-z", [MOCHA_FORK])], SUPPORTED);
    expect(onlyHostZ[0]).toBeDefined();
    rememberPluginThemeHost(onlyHostZ[0]);

    const afterPick = bothHosts();
    expect(afterPick).toHaveLength(1);
    expect(afterPick[0]?.serverId).toBe("host-z");
    expect(afterPick[0]?.theme.colors.surface0).toBe("#11111b");

    const withoutHostZ = collectPluginThemes([installed("host-a", [MOCHA])], SUPPORTED);
    expect(withoutHostZ[0]?.serverId).toBe("host-a");
    expect(withoutHostZ[0]?.theme.colors.surface0).toBe("#1e1e2e");
  });

  // Every daemon offers the built-in themes, so several hosts usually answer one theme id. The rule,
  // in order: the host picked this session, else the newest daemon (a valid version beats a missing
  // one), else registry order. The pick is
  // module state that a reload clears, so this runs the whole rule in one test on its own theme id.
  it("picks a theme's host: picked this session, else newest daemon, else registry order", () => {
    const LATTE_FORK = { ...LATTE, colors: { ...LATTE.colors, background: "#fafafa" } };
    const plugins = [installed("host-a", [LATTE]), installed("host-z", [LATTE_FORK])];
    const versions = new Map([
      ["host-a", "26.12.1006"],
      ["host-z", "26.12.1100"],
    ]);

    const newest = collectPluginThemes(plugins, SUPPORTED, versions);
    expect(newest[0]?.serverId).toBe("host-z");
    expect(newest[0]?.theme.colors.surface0).toBe("#fafafa");

    // A valid version beats a missing one, whatever the registry order.
    const unknownFirst = collectPluginThemes(
      plugins,
      SUPPORTED,
      new Map([
        ["host-a", null],
        ["host-z", "26.12.1006"],
      ]),
    );
    expect(unknownFirst[0]?.serverId).toBe("host-z");

    // Equal versions, such as two source revisions of one release, keep registry order.
    const tie = collectPluginThemes(
      plugins,
      SUPPORTED,
      new Map([
        ["host-a", "26.12.1006"],
        ["host-z", "26.12.1006"],
      ]),
    );
    expect(tie[0]?.serverId).toBe("host-a");

    const olderHost = collectPluginThemes([installed("host-a", [LATTE])], SUPPORTED, versions);
    expect(olderHost[0]).toBeDefined();
    rememberPluginThemeHost(olderHost[0]);
    const picked = collectPluginThemes(plugins, SUPPORTED, versions);
    expect(picked[0]?.serverId).toBe("host-a");
    expect(picked[0]?.theme.colors.surface0).toBe("#eff1f5");
  });
});
