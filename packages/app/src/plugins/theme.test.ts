import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { QueryClient } from "@tanstack/react-query";
import type { PluginThemeContribution } from "@getpaseo/plugin";
import { describe, expect, it, vi } from "vitest";
import { darkTheme, lightTheme } from "@/styles/theme";
import {
  collectPluginThemes,
  parsePluginThemeContribution,
  pluginThemeSnapshot,
  rememberPluginThemeHost,
  resolveSelectedPluginTheme,
  type PluginThemeOption,
} from "./themes";
import { createMarkdownStyles } from "@/components/markdown/styles";
import { logoPalette } from "@/components/icons/vorteo-logo-palette";
import { toPluginTheme } from "./theme";
import {
  LAYOUT_SETTINGS,
  LAYOUT_SETTING_KEYS,
  resolveLayoutSetting,
} from "@/layout-settings/registry";
import { HOME_PAGES, resolveHomeLinksParts } from "@/components/sidebar/home-links";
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
      signalMarks: "colored",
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

    // Accent text, sidebar hover, the active tab, destructive labels and the held mark keep
    // today's values unless the theme sets them.
    expect(plain.colors.accentText).toBe(plain.colors.accentBright);
    expect(plain.colors.surfaceSidebarHover).toBe(plain.colors.surface1);
    expect(plain.colors.destructiveForeground).toBe("#ffffff");
    expect(plain.colors.statusDotHeld).toBe(plain.colors.statusDotWarning);
    const refined: PluginThemeContribution = {
      ...tinted,
      colors: {
        ...tinted.colors,
        accentText: "#f5c2e7",
        sidebarHover: "#232334",
        selectedTab: "#1e1e2e",
        destructiveForeground: "#000000",
      },
      status: {
        success: "#a6e3a1",
        danger: "#f38ba8",
        warning: "#f9e2af",
        merged: "#cba6f7",
        held: "#fab387",
      },
    };
    const own = collectPluginThemes([installed("host-a", [refined])], hosts)[0].theme;
    expect(own.colors).toMatchObject({
      accentText: "#f5c2e7",
      surfaceSidebarHover: "#232334",
      surfaceSidebarSelected: "#2f3a33",
      surfaceSelectedTab: "#1e1e2e",
      destructiveForeground: "#000000",
      statusDotHeld: "#fab387",
    });

    // The logo of a theme without a built-in one: unchanged until a theme sets its accent text.
    expect(logoPalette(plain)).toEqual({
      mode: "gradient",
      start: plain.colors.foreground,
      end: plain.colors.accentBright,
    });
    expect(logoPalette(own).end).toBe("#f5c2e7");
    const latte = collectPluginThemes([installed("host-a", [LATTE])], hosts)[0].theme;
    expect(logoPalette(latte).mode).toBe("rainbow");
    // Spelling the accent differently is not a different accent text.
    const sameText: PluginThemeContribution = {
      ...LATTE,
      colors: { ...LATTE.colors, accentText: LATTE.colors.accent?.toUpperCase() },
    };
    const sameLatte = collectPluginThemes([installed("host-a", [sameText])], hosts)[0].theme;
    expect(logoPalette(sameLatte).mode).toBe("rainbow");
    const latteText: PluginThemeContribution = {
      ...LATTE,
      colors: { ...LATTE.colors, accentText: "#1e66f5" },
    };
    const ownLatte = collectPluginThemes([installed("host-a", [latteText])], hosts)[0].theme;
    expect(logoPalette(ownLatte)).toEqual({
      mode: "gradient",
      start: ownLatte.colors.foreground,
      end: "#1e66f5",
    });
    // The startup splash accepts six-digit colours only, so the logo stores that form.
    for (const [accentText, end] of [
      ["#ffe", "#ffffee"],
      ["#1e66f5cc", "#1e66f5"],
    ]) {
      const short: PluginThemeContribution = { ...LATTE, colors: { ...LATTE.colors, accentText } };
      const shortTheme = collectPluginThemes([installed("host-a", [short])], hosts)[0].theme;
      expect(logoPalette(shortTheme).end).toBe(end);
    }
  });

  it("keeps the floating frame and stock controls unless a theme asks for docked or hairline", () => {
    const hosts = new Set(["host-a"]);
    const plain = collectPluginThemes([installed("host-a", [MOCHA])], hosts)[0].theme;
    expect([plain.chrome, plain.affordance]).toEqual(["floating", "stock"]);
    // What each shared control painted before the tokens existed.
    expect(plain.colors).toMatchObject({
      countBadgeBackground: plain.colors.surface2,
      buttonOutlineBackground: plain.colors.surface2,
      buttonOutlineBorder: "transparent",
      statusBadgeBackground: plain.colors.surface3,
      statusBadgeBorder: plain.colors.border,
      dropdownTriggerBackground: "transparent",
      iconButtonRestingBorder: "transparent",
      toolbarTriggerRestingBorder: "transparent",
    });

    const framed: PluginThemeContribution = { ...MOCHA, chrome: "docked", affordance: "hairline" };
    const theme = collectPluginThemes([installed("host-a", [framed])], hosts)[0].theme;
    expect([theme.chrome, theme.affordance]).toEqual(["docked", "hairline"]);
    expect(theme.colors.iconButtonRestingBorder).toBe(theme.colors.border);
    expect(theme.colors.countBadgeBackground).toBe("transparent");
  });

  it("paints declared depth shades and lifts light cards; without depth every level keeps today's surface", () => {
    const hosts = new Set(["host-a"]);
    const plain = collectPluginThemes([installed("host-a", [MOCHA])], hosts)[0].theme;
    expect(plain.depth.declared).toBe(false);
    expect(plain.depth.cardShadow.elevation).toBe(0);
    expect(plain.colors).toMatchObject({
      depthInstall: plain.colors.surfaceSidebar,
      depthWorkspace: plain.colors.surfaceSidebar,
      depthThread: plain.colors.surface0,
      depthCard: plain.colors.surfacePanel,
      depthSubagent: plain.colors.surfacePanel,
      depthCardBorder: plain.colors.border,
    });

    const shades = {
      install: "#11111b",
      workspace: "#181825",
      thread: "#1e1e2e",
      card: "#313244",
      subagent: "#45475a",
    };
    const dark = collectPluginThemes([installed("host-a", [{ ...MOCHA, depth: shades }])], hosts)[0]
      .theme;
    expect(dark.depth.declared).toBe(true);
    const levels = [
      dark.colors.depthInstall,
      dark.colors.depthWorkspace,
      dark.colors.depthThread,
      dark.colors.depthCard,
      dark.colors.depthSubagent,
    ];
    expect(levels).toEqual(Object.values(shades));
    expect(dark.colors.surfaceWorkspace).toBe(shades.workspace);
    // The sidebar is the workspace level: row cutouts and fades match the box they sit in.
    expect(dark.colors.surfaceSidebar).toBe(shades.workspace);
    expect(dark.depth.cardShadow.elevation).toBe(0);

    const light = collectPluginThemes(
      [
        installed("host-a", [
          {
            ...LATTE,
            depth: {
              install: "#dce0e8",
              workspace: "#e6e9ef",
              thread: "#eff1f5",
              card: "#ffffff",
              subagent: "#ffffff",
            },
          },
        ]),
      ],
      hosts,
    )[0].theme;
    expect(light.depth.cardShadow.elevation).toBeGreaterThan(0);
    // A white card on a white card keeps an outline.
    expect(light.colors.depthSubagentBorder).not.toBe(light.colors.border);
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
    // A word this version does not know still fails the theme.
    expect(() => parsePluginThemeContribution({ ...MOCHA, chrome: "sunken" })).toThrow();
    expect(() => parsePluginThemeContribution({ ...MOCHA, affordance: "outlined" })).toThrow();
    // Depth shades are surfaces text sits on, so they are opaque: a translucent one would be
    // painted solid, and black text could land on a black card.
    const opaqueDepth = {
      install: "#000000",
      workspace: "#111111",
      thread: "#222222",
      card: "#333333",
      subagent: "#444444",
    };
    expect(() => parsePluginThemeContribution({ ...MOCHA, depth: opaqueDepth })).not.toThrow();
    expect(() =>
      parsePluginThemeContribution({ ...MOCHA, depth: { ...opaqueDepth, card: "#ffffffff" } }),
    ).not.toThrow();
    for (const translucent of ["#00000000", "#00000010"]) {
      expect(() =>
        parsePluginThemeContribution({
          ...MOCHA,
          depth: { ...opaqueDepth, workspace: translucent },
        }),
      ).toThrow();
    }
    // Depth is all five shades or none.
    expect(() =>
      parsePluginThemeContribution({ ...MOCHA, depth: { install: "#000000", card: "#111111" } }),
    ).toThrow();
    // Layout suggestions are not paint: a setting or a word this version does not know drops that
    // one suggestion, and the theme still loads with the rest.
    const suggesting = parsePluginThemeContribution({
      ...MOCHA,
      layout: { homeLinks: "icons", sidebarRows: "sideways", futureSetting: "on" },
    });
    expect(suggesting.layout).toEqual({ homeLinks: "icons" });
    expect(parsePluginThemeContribution({ ...MOCHA, layout: "panel" }).layout).toEqual({});
    expect(parsePluginThemeContribution(MOCHA)).not.toHaveProperty("layout");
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

// The same functions in every theme and every layout: what a theme paints never decides a layout,
// each layout setting always resolves to one of its own words, and a layout only moves things.
describe("layout stays apart from paint", () => {
  const everySetting = Object.fromEntries(
    LAYOUT_SETTING_KEYS.map((key) => [key, LAYOUT_SETTINGS[key][1]]),
  );

  it("resolves the same layout whatever frame, control style or depth a theme paints", () => {
    const painted = parsePluginThemeContribution({
      ...MOCHA,
      chrome: "docked",
      affordance: "hairline",
      depth: {
        install: "#000000",
        workspace: "#111111",
        thread: "#222222",
        card: "#333333",
        subagent: "#444444",
      },
    });
    const suggesting = parsePluginThemeContribution({ ...MOCHA, layout: everySetting });
    for (const key of LAYOUT_SETTING_KEYS) {
      const [stock, other] = LAYOUT_SETTINGS[key];
      // Paint alone suggests nothing: a docked, hairline, depth theme keeps the stock layout.
      expect(resolveLayoutSetting(key, null, painted.layout ?? {}).value).toBe(stock);
      // A theme that suggests every setting switches each one on, and the device can still
      // switch any single one back.
      expect(resolveLayoutSetting(key, null, suggesting.layout ?? {}).value).toBe(other);
      expect(resolveLayoutSetting(key, stock, suggesting.layout ?? {}).value).toBe(stock);
    }
  });

  it("keeps every Home destination reachable in both Home layouts", () => {
    const rows = resolveHomeLinksParts({ homeLinks: "rows" });
    const panel = resolveHomeLinksParts({ homeLinks: "icons" });
    // Rows: Dashboard is a row, and History and Schedules are the toolbar's own buttons.
    expect(rows.dashboardRow).toBe(true);
    // Panel: all three are icons, and Dashboard gains a command, since its row is gone.
    expect(panel.pageIcons).toEqual([...HOME_PAGES]);
    expect(panel.dashboardCommand).toBe(true);
    // The global lists are drawn in exactly one place in each layout.
    expect(new Set([rows.globals, panel.globals]).size).toBe(2);
  });
});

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

// A plugin theme arrives only after its host's plugin catalog loads, so a reload painted the
// default theme first. The selected theme is remembered and painted until that host answers.
describe("resolveSelectedPluginTheme", () => {
  const shaped = {
    ...MOCHA,
    shape: { sidebarControlHeight: 28, headerHeight: 36, splitButtonHeight: 26, tabHeight: 28 },
  };
  const [live] = collectPluginThemes([installed("host-a", [shaped])], new Set(["host-a"]));
  const snapshot = pluginThemeSnapshot(live, "26.12.1100");
  const input = {
    pluginThemeId: live.id,
    snapshot,
    options: [] as PluginThemeOption[],
    snapshotHostStatus: "loading" as const,
    configuredHosts: new Set(["host-a"]) as ReadonlySet<string> | null,
  };
  const resolve = (overrides: Partial<Parameters<typeof resolveSelectedPluginTheme>[0]>) =>
    resolveSelectedPluginTheme({ ...input, ...overrides });

  it("paints the copy until its host answers, and clears it only for a definite reason", () => {
    const loading = resolve({});
    expect(loading.option?.theme.colors.surface0).toBe(live.theme.colors.surface0);
    expect(loading.option?.theme.shape).toEqual(live.theme.shape);
    // A failed catalog request has not answered either; it is asked again on reconnect.
    expect(resolve({ snapshotHostStatus: "error" }).option?.id).toBe(live.id);
    // Until the host list itself has loaded, the copy still paints.
    expect(resolve({ configuredHosts: null }).option?.id).toBe(live.id);
    expect(resolve({ options: [live] })).toEqual({ option: live, discardSnapshot: false });

    // Answered without the theme, removed from this device (or back under a new id), or a copy
    // this version cannot validate: nothing to paint, and the copy is cleared.
    for (const gone of [
      resolve({ snapshotHostStatus: "ready" }),
      resolve({ configuredHosts: new Set(["host-b"]) }),
      resolve({
        snapshot: { ...snapshot, contribution: { ...snapshot.contribution, colors: "x" } },
      }),
    ]) {
      expect(gone).toEqual({ option: null, discardSnapshot: true });
    }
    // Another theme selected: the copy is neither painted nor cleared.
    expect(resolve({ pluginThemeId: "other/theme/x" })).toEqual({
      option: null,
      discardSnapshot: false,
    });
    // The copy carries the theme's layout suggestions, so startup has them before plugins load.
    const [suggesting] = collectPluginThemes(
      [installed("host-a", [{ ...shaped, layout: { homeLinks: "icons" } }])],
      new Set(["host-a"]),
    );
    const remembered = resolve({ snapshot: pluginThemeSnapshot(suggesting, null) });
    expect(remembered.option?.contribution.layout).toEqual({ homeLinks: "icons" });
    expect(loading.option?.contribution.layout).toBeUndefined();
    // A translated name longer than a contribution name may be still restores.
    const longName = "A very long translated theme name that runs past sixty characters";
    expect(resolve({ snapshot: { ...snapshot, name: longName } }).option?.name).toBe(longName);
  });

  // Two hosts answer the same id with different palettes. After a reload the remembered host wins
  // only a tie between equal or unknown daemon versions; a newer daemon always wins.
  it("lets the remembered host break a version tie, never outrank a newer daemon", () => {
    // Its own plugin id, so no host picked earlier in this file applies.
    const fresh = (serverId: string, theme: PluginThemeContribution) => ({
      ...installed(serverId, [theme]),
      id: "peer-test",
    });
    const remembered = pluginThemeSnapshot(
      collectPluginThemes([fresh("host-z", MOCHA_FORK)], new Set(["host-z"]))[0],
      "26.12.1100",
    );
    const both = new Set(["host-b", "host-z"]);
    const fallback = new Map([[remembered.id, "host-z"]]);
    const equal = new Map([
      ["host-b", "26.12.1100"],
      ["host-z", "26.12.1100"],
    ]);
    const newerB = new Map([
      ["host-b", "26.12.1200"],
      ["host-z", "26.12.1100"],
    ]);
    const base = { pluginThemeId: remembered.id, snapshot: remembered, configuredHosts: both };

    // host-b answers first while host-z has not connected, so only host-b's version is live and
    // host-z's is the one recorded with the copy. The copy stays unless host-b is strictly newer.
    const [peerOnly] = collectPluginThemes([fresh("host-b", MOCHA)], both);
    const peerFirst = (peerVersion: string, copyVersion: string | null | undefined) =>
      resolve({
        ...base,
        snapshot: { ...remembered, daemonVersion: copyVersion },
        options: [peerOnly],
        hostVersions: new Map([["host-b", peerVersion]]),
      }).option?.serverId;
    expect(peerFirst("26.12.1100", "26.12.1200")).toBe("host-z");
    expect(peerFirst("26.12.1100", "26.12.1100")).toBe("host-z");
    expect(peerFirst("26.12.1200", "26.12.1100")).toBe("host-b");
    // A copy saved without the version (an older app) counts as an unknown, older version.
    expect(peerFirst("26.12.1100", undefined)).toBe("host-b");

    // Both answered. host-b sorts first, so without the tie-break it would win the tie.
    const plugins = [fresh("host-b", MOCHA), fresh("host-z", MOCHA_FORK)];
    const tie = collectPluginThemes(plugins, both, equal, fallback);
    const answered = resolve({ ...base, options: tie, snapshotHostStatus: "ready" });
    expect(answered.option?.serverId).toBe("host-z");
    expect(answered.option?.theme.colors.surface0).toBe(
      resolve({ ...base, options: [peerOnly], hostVersions: equal }).option?.theme.colors.surface0,
    );
    expect(collectPluginThemes(plugins, both, newerB, fallback)[0]?.serverId).toBe("host-b");
  });

  it("omits retired classic plugin themes and discards a remembered classic selection", () => {
    const classicPlugin = {
      ...installed("host-a", [
        { ...MOCHA, id: "dark", name: "Classic Dark" },
        { ...MOCHA, id: "light", name: "Classic Light", appearance: "light" as const },
      ]),
      id: "classic",
    };
    const strataPlugin = {
      ...installed("host-a", [{ ...MOCHA, id: "dark", name: "Strata Dark" }]),
      id: "strata",
    };

    const collected = collectPluginThemes([classicPlugin, strataPlugin], new Set(["host-a"]));
    expect(collected.map((option) => option.id)).toEqual(["strata/theme/dark"]);

    const resolved = resolveSelectedPluginTheme({
      pluginThemeId: "classic/theme/dark",
      snapshot: { ...snapshot, id: "classic/theme/dark", name: "Classic Dark" },
      options: collected,
      snapshotHostStatus: "loading",
      configuredHosts: new Set(["host-a"]),
    });
    expect(resolved).toEqual({ option: null, discardSnapshot: true });
  });
});
