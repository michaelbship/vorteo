import { beforeEach, describe, expect, it, vi } from "vitest";
import { darkHighlightColors, resolveSyntaxColors } from "@getpaseo/highlight/colors";
import { REGISTERED_THEMES, type Theme } from "@/styles/theme";
import { applyAppearance, applyContributedTheme, type AppearanceInput } from "./apply";
import { readThemeDimension } from "./shape";

// Override the global react-native-unistyles mock (vitest.setup.ts) so that
// UnistylesRuntime.updateTheme is a spy that records (themeName, updater) calls.
const { runtime, updateTheme } = vi.hoisted(() => {
  const updateThemeSpy = vi.fn();
  return {
    runtime: {
      themeName: undefined as string | undefined,
      updateTheme: updateThemeSpy,
      getTheme: vi.fn(),
      setTheme: vi.fn(),
      setAdaptiveThemes: vi.fn(),
    },
    updateTheme: updateThemeSpy,
  };
});
vi.mock("react-native-unistyles", () => ({ UnistylesRuntime: runtime }));

const ALL_THEME_KEYS = Object.keys(REGISTERED_THEMES);

// The signature of the updater passed to UnistylesRuntime.updateTheme.
type ThemeUpdater = (theme: FakeTheme) => FakeTheme;

// The subset of the theme shape the updater reads / spreads. The real Theme type
// is a frozen `as const` literal; the updater only touches these fields. Casting a
// fake of this shape through `unknown` to ThemeUpdater's param is test-only.
interface FakeTheme {
  colorScheme: "light" | "dark";
  fontFamily: { ui: string; mono: string };
  fontSize: {
    code: number;
    content: number;
    sm: number;
    base: number;
    lg: number;
    xl: number;
    "2xl": number;
    "3xl": number;
    "4xl": number;
  };
  lineHeight: { diff: number };
  contentMaxWidth: number;
  shape?: Record<string, number>;
  colors: { foreground: string; syntax: Record<string, string> };
}

function makeFakeTheme(): FakeTheme {
  return {
    colorScheme: "dark",
    fontFamily: { ui: "seed-ui-stack", mono: "seed-mono-stack" },
    fontSize: {
      code: 12,
      content: 15,
      sm: 12,
      base: 14,
      lg: 16,
      xl: 18,
      "2xl": 20,
      "3xl": 22,
      "4xl": 26,
    },
    lineHeight: { diff: 22 },
    contentMaxWidth: 820,
    colors: { foreground: "#fff", syntax: {} },
  };
}

function makeInput(overrides: Partial<AppearanceInput> = {}): AppearanceInput {
  return {
    uiFontFamily: "",
    monoFontFamily: "",
    uiBaseFontSize: 14,
    contentFontSize: 15,
    codeFontSize: 12,
    contentMaxWidth: 820,
    syntaxTheme: "one",
    ...overrides,
  };
}

// Run a single captured updater (default the first) against a fresh fake theme.
function runCapturedUpdater(call = 0): FakeTheme {
  const updater = updateTheme.mock.calls[call]?.[1] as unknown as ThemeUpdater;
  return updater(makeFakeTheme());
}

describe("applyAppearance", () => {
  beforeEach(() => {
    updateTheme.mockReset();
    runtime.themeName = undefined;
    runtime.getTheme.mockReset();
    runtime.getTheme.mockImplementation(() => makeFakeTheme());
  });

  it("patches every registered Unistyles theme exactly once", () => {
    applyAppearance(makeInput());

    expect(updateTheme).toHaveBeenCalledTimes(ALL_THEME_KEYS.length);
    expect(updateTheme.mock.calls.map((call) => call[0])).toEqual([...ALL_THEME_KEYS]);
  });

  it("does not republish unchanged appearance when switching or previewing themes", () => {
    const themes = new Map(ALL_THEME_KEYS.map((key) => [key, makeFakeTheme()]));
    runtime.getTheme.mockImplementation((key: string) => themes.get(key));
    updateTheme.mockImplementation((key: string, updater: ThemeUpdater) => {
      themes.set(key, updater(themes.get(key)!));
    });
    applyAppearance(makeInput());
    updateTheme.mockClear();
    runtime.themeName = "ember";
    applyAppearance(makeInput());
    expect(updateTheme).not.toHaveBeenCalled();

    // A contributed theme can be replaced while the user's settings stay equal.
    themes.set("ember", makeFakeTheme());
    applyAppearance(makeInput());
    expect(updateTheme.mock.calls.map((call) => call[0])).toEqual(["ember"]);
    updateTheme.mockClear();
    applyAppearance(makeInput({ uiBaseFontSize: 18 }));
    expect(updateTheme).toHaveBeenCalledTimes(ALL_THEME_KEYS.length);
    // Classic themes apply the 1.1x typography scale (18 * 1.1 -> 20).
    expect(themes.get("ember")?.fontSize.base).toBe(20);
  });

  it("patches the active theme before inactive registry entries", () => {
    runtime.themeName = "ember";

    applyAppearance(makeInput({ uiBaseFontSize: 15 }));

    expect(updateTheme.mock.calls.map((call) => call[0])).toEqual([
      "ember",
      ...ALL_THEME_KEYS.filter((key) => key !== "ember"),
    ]);
  });

  it("patches the content max width into the theme", () => {
    applyAppearance(makeInput({ contentMaxWidth: 1600 }));

    expect(runCapturedUpdater().contentMaxWidth).toBe(1600);
  });

  it("resolves an empty UI font family to each theme's authored stack", () => {
    applyAppearance(makeInput({ uiFontFamily: "" }));

    for (const [index, key] of ALL_THEME_KEYS.entries()) {
      expect(runCapturedUpdater(index).fontFamily.ui).toBe(
        REGISTERED_THEMES[key as keyof typeof REGISTERED_THEMES].fontFamily.ui,
      );
    }
  });

  it("keeps a selected plugin theme's own typeface in its slot", () => {
    const authored = REGISTERED_THEMES.pluginDark;
    const contributedTheme = {
      ...authored,
      fontFamily: { ...authored.fontFamily, ui: "contributed-ui" },
    };

    applyAppearance(makeInput({ contributedTheme }));

    expect(runCapturedUpdater(ALL_THEME_KEYS.indexOf("pluginDark")).fontFamily.ui).toBe(
      "contributed-ui",
    );
  });

  it("keeps a plugin theme's shape, the default on touch, and grows it with the text size", () => {
    const authored = REGISTERED_THEMES.pluginDark;
    const contributedTheme = {
      ...authored,
      shape: { ...authored.shape, headerHeight: 36, splitButtonHeight: 26, tabHeight: 28 },
    };
    const slot = ALL_THEME_KEYS.indexOf("pluginDark");

    applyAppearance(makeInput({ contributedTheme }));
    expect(runCapturedUpdater(slot).shape).toEqual(contributedTheme.shape);

    updateTheme.mockClear();
    applyAppearance(makeInput({ contributedTheme, touch: true }));
    expect(runCapturedUpdater(slot).shape).toEqual(authored.shape);

    updateTheme.mockClear();
    applyAppearance(makeInput({ contributedTheme, uiBaseFontSize: 21 }));
    expect(runCapturedUpdater(slot).shape).toMatchObject({ tabHeight: 42, headerHeight: 48 });
  });

  it("passes a non-empty UI font family through trimmed", () => {
    applyAppearance(makeInput({ uiFontFamily: "  Menlo  " }));

    expect(runCapturedUpdater().fontFamily.ui).toBe("Menlo");
  });

  it("scales the whole UI ramp proportionally while preserving ratios (1.1x on classic themes)", () => {
    applyAppearance(makeInput({ uiBaseFontSize: 15 }));

    const { fontSize } = runCapturedUpdater();
    expect(fontSize.base).toBe(17);
    expect(fontSize.sm).toBe(14);
    expect(fontSize.lg).toBe(19);
    expect(fontSize.xl).toBe(21);
    expect(fontSize["4xl"]).toBe(31);
  });

  it("keeps plugin themes (Strata) at 1x font sizes while classic themes scale by 1.1x", () => {
    const pluginTheme = { ...REGISTERED_THEMES.pluginDark, appearance: null };
    const pluginSlot = ALL_THEME_KEYS.indexOf("pluginDark");
    const classicSlot = ALL_THEME_KEYS.indexOf("dark");

    applyAppearance(makeInput({ contributedTheme: pluginTheme }));

    expect(runCapturedUpdater(pluginSlot).fontSize).toEqual({
      sm: 12,
      base: 14,
      lg: 16,
      xl: 18,
      "2xl": 20,
      "3xl": 22,
      "4xl": 26,
      content: 15,
      code: 12,
    });
    expect(runCapturedUpdater(classicSlot).fontSize).toEqual({
      sm: 13,
      base: 15,
      lg: 18,
      xl: 20,
      "2xl": 22,
      "3xl": 24,
      "4xl": 29,
      content: 17,
      code: 13,
    });
  });

  it("derives the UI ramp from the canonical sizes, not the live theme (no compounding)", () => {
    applyAppearance(makeInput({ uiBaseFontSize: 15 }));

    // Simulate a theme whose fontSize was already scaled by a prior apply; the
    // updater must ignore it and rebuild from the authored FONT_SIZE ramp.
    const updater = updateTheme.mock.calls[0]?.[1] as unknown as ThemeUpdater;
    const alreadyScaled = makeFakeTheme();
    alreadyScaled.fontSize = {
      code: 4,
      content: 4,
      sm: 4,
      base: 4,
      lg: 4,
      xl: 4,
      "2xl": 4,
      "3xl": 4,
      "4xl": 4,
    };

    const { fontSize } = updater(alreadyScaled);
    expect(fontSize.base).toBe(17); // rebuilt from FONT_SIZE * 1.1, not the live value of 4
    expect(fontSize.lg).toBe(19);
  });

  it("leaves the UI ramp at authored sizes when only the code size changes", () => {
    applyAppearance(makeInput({ uiBaseFontSize: 14, codeFontSize: 10 }));

    const { fontSize } = runCapturedUpdater();
    expect(fontSize.base).toBe(15);
    expect(fontSize.lg).toBe(18);
    expect(fontSize.sm).toBe(13);
    expect(fontSize.code).toBe(11);
  });

  it("sets content size independently of the interface and code sizes", () => {
    applyAppearance(makeInput({ uiBaseFontSize: 14, contentFontSize: 19, codeFontSize: 10 }));

    const { fontSize } = runCapturedUpdater();
    expect(fontSize.base).toBe(15);
    expect(fontSize.content).toBe(21);
    expect(fontSize.code).toBe(11);
  });

  it("sets fontSize.code to codeFontSize (scaled 1.1x on classic) regardless of the UI font size", () => {
    applyAppearance(makeInput({ uiBaseFontSize: 14, codeFontSize: 18 }));

    expect(runCapturedUpdater().fontSize.code).toBe(20);
  });

  it("couples lineHeight.diff to the resolved code font size", () => {
    applyAppearance(makeInput({ codeFontSize: 18 }));

    expect(runCapturedUpdater().lineHeight.diff).toBe(Math.round(20 * 1.5)); // 30
  });

  it("swaps colors.syntax to the resolved palette for the named theme", () => {
    applyAppearance(makeInput({ syntaxTheme: "dracula" }));

    const { colors } = runCapturedUpdater();
    expect(colors.syntax).toEqual(resolveSyntaxColors("dracula", "dark"));
  });

  it("resolves a syntax theme using the theme's own color scheme", () => {
    applyAppearance(makeInput({ syntaxTheme: "github" }));

    // makeFakeTheme().colorScheme === "dark" -> github resolves to the dark palette.
    expect(runCapturedUpdater().colors.syntax).toEqual(darkHighlightColors);
    expect(runCapturedUpdater().colors.syntax).toEqual(resolveSyntaxColors("github", "dark"));
  });
});

describe("applyContributedTheme", () => {
  beforeEach(() => {
    updateTheme.mockReset();
    runtime.setTheme.mockReset();
  });

  // A plugin theme arrives with the authored sizes. Writing it raw and patching it after it became
  // active left mounted text at the authored content size on web.
  it("writes a plugin theme with the user's sizes and its shape before selecting its slot", () => {
    const themes = new Map<string, Theme>(Object.entries(REGISTERED_THEMES));
    const activated: Array<{
      key: string;
      contentSize: number;
      contentWidth: number;
      headerHeight: number;
    }> = [];
    runtime.getTheme.mockImplementation((key: string) => themes.get(key));
    updateTheme.mockImplementation((key: string, updater: (theme: Theme) => Theme) => {
      themes.set(key, updater(themes.get(key)!));
    });
    runtime.setTheme.mockImplementation((key: string) => {
      runtime.themeName = key;
      const theme = themes.get(key)!;
      activated.push({
        key,
        contentSize: theme.fontSize.content,
        contentWidth: theme.contentMaxWidth,
        headerHeight: theme.shape.headerHeight,
      });
    });
    const authored = { ...REGISTERED_THEMES.pluginDark, appearance: null };
    const compact = { ...authored, shape: { ...authored.shape, headerHeight: 36 } };

    applyContributedTheme(compact, makeInput({ contentFontSize: 19, contentMaxWidth: 1000 }));

    expect(activated).toEqual([
      { key: "pluginDark", contentSize: 19, contentWidth: 1000, headerHeight: 36 },
    ]);
  });
});

describe("switching plugin themes in place", () => {
  // Two dark plugin themes share one slot. Layout code reads the slot through the same reader as
  // `useThemeDimension`, so it must see the second theme's sizes as soon as that theme is applied,
  // and the text-size growth on top of them.
  it("gives layout the new theme's sizes in the same slot, grown with larger text", () => {
    const themes = new Map<string, Theme>(Object.entries(REGISTERED_THEMES));
    runtime.themeName = undefined;
    runtime.getTheme.mockImplementation((key: string = runtime.themeName!) => themes.get(key));
    updateTheme.mockImplementation((key: string, updater: (theme: Theme) => Theme) => {
      themes.set(key, updater(themes.get(key)!));
    });
    runtime.setTheme.mockImplementation((key: string) => {
      runtime.themeName = key;
    });
    const authored = REGISTERED_THEMES.pluginDark;
    const first = { ...authored, shape: { ...authored.shape, headerHeight: 36, tabHeight: 28 } };
    const second = { ...authored, shape: { ...authored.shape, headerHeight: 40, tabHeight: 32 } };
    const select = (theme: Theme, uiBaseFontSize = 14) => {
      const input = makeInput({ contributedTheme: theme, uiBaseFontSize });
      applyContributedTheme(theme, input);
      applyAppearance(input);
      return [readThemeDimension("headerHeight"), readThemeDimension("tabHeight")];
    };

    expect(select(first)).toEqual([36, 28]);
    expect(select(second)).toEqual([40, 32]);
    // 21px text is 1.5x the 14px base: heights grow, never past the 48 and 44 defaults.
    expect(select(second, 21)).toEqual([48, 44]);
    expect(select(first, 21)).toEqual([48, 42]);
    expect(select(first)).toEqual([36, 28]);
  });
});

describe("data saver appearance", () => {
  beforeEach(() => {
    updateTheme.mockReset();
    runtime.themeName = undefined;
    runtime.getTheme.mockReset();
    runtime.getTheme.mockImplementation(() => makeFakeTheme());
  });
  it("data saver uses system fonts without changing saved choices and restores them when disabled", () => {
    const saved = makeInput({ uiFontFamily: "Saved UI", monoFontFamily: "Saved Mono" });
    applyAppearance({ ...saved, dataSaver: true });
    expect(runCapturedUpdater().fontFamily).toMatchObject({
      ui: "system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    });
    expect(saved.uiFontFamily).toBe("Saved UI");
    expect(saved.monoFontFamily).toBe("Saved Mono");
    updateTheme.mockClear();
    applyAppearance(saved);
    expect(runCapturedUpdater().fontFamily).toMatchObject({ ui: "Saved UI", mono: "Saved Mono" });
  });
});
