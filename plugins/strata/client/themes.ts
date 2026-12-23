import type { PluginThemeColors, PluginThemeContribution } from "@getpaseo/plugin";

// The theme's display name, the only place it is written in code. The two themes are named from
// it. The plugin id (its folder, manifest and built-in list entry) is separate; see the guide.
const THEME_NAME = "Strata";

// Compact desktop sizes: 10px panels, 6px controls and tabs, a 42px header. Touch and narrow
// windows ignore them, and the heights grow when the interface text is enlarged.
const SHAPE = {
  panelRadius: 10,
  controlRadius: 6,
  sidebarControlHeight: 30,
  headerHeight: 42,
  splitButtonHeight: 28,
  tabHeight: 30,
  tabRadius: 6,
  tabPaddingHorizontal: 9,
  tabContentGap: 6,
};

// Layout these themes suggest. A suggestion applies only while the user has not set that setting
// on their device, and an app that does not know one ignores it.
const LAYOUT: PluginThemeContribution["layout"] = {
  homeLinks: "icons",
  sidebarRows: "mark",
  threadOrder: "newest",
  rowDrag: "pressAndHold",
  composer: "floating",
};

// A docked frame with hairline controls and five declared depth shades, from the outside of the
// app (install) to the innermost card (subagent). Each step is a shade, not a hue: colour is kept
// for meaning, so status marks and project icons are in colour and selection is shading. Accent
// text, the sidebar hover and the text on destructive buttons are set where the derived value
// would be hard to read or invisible.
const DARK: PluginThemeContribution = {
  id: "dark",
  name: `${THEME_NAME} Dark`,
  appearance: "dark",
  colors: {
    background: "#1c1f1e",
    foreground: "#fafafa",
    raised: "#141716",
    control: "#242726",
    border: "#2a2f2e",
    accent: "#20744a",
    mutedForeground: "#a1a5a4",
    ring: "#7ccba0",
    sidebar: "#141716",
    fill: "#2d302f",
    strongFill: "#39403e",
    strongBorder: "#39403e",
    accentBright: "#35c264",
    accentHover: "#2aa468",
    accentForeground: "#ffffff",
    faintForeground: "#979b9a",
    destructive: "#f7796d",
    terminalBlack: "#777780",
    terminalBrightBlack: "#a8adab",
    selection: "#2b2f2e",
    panel: "#242726",
    accentText: "#7ccba0",
    sidebarHover: "#191d1c",
    selectedTab: "#1c1f1e",
    destructiveForeground: "#000000",
  },
  signalMarks: "colored",
  projectIcons: "color",
  font: "system",
  shape: SHAPE,
  chrome: "docked",
  affordance: "hairline",
  layout: LAYOUT,
  depth: {
    install: "#0c0f0e",
    workspace: "#141716",
    thread: "#1c1f1e",
    card: "#242726",
    subagent: "#2d302f",
  },
};

const LIGHT: PluginThemeContribution = {
  id: "light",
  name: `${THEME_NAME} Light`,
  appearance: "light",
  colors: {
    background: "#f6f6f7",
    foreground: "#1a1a1e",
    raised: "#eeeeef",
    control: "#ffffff",
    border: "#d9d9de",
    accent: "#20744a",
    mutedForeground: "#52525b",
    ring: "#20744a",
    sidebar: "#eeeeef",
    fill: "#e7e7ea",
    strongFill: "#ffffff",
    strongBorder: "#c8c8cf",
    accentBright: "#299f51",
    accentHover: "#1c6a43",
    accentForeground: "#ffffff",
    faintForeground: "#606066",
    destructive: "#8f3a33",
    terminalBlack: "#353540",
    terminalBrightBlack: "#5f5f69",
    selection: "#ffffff",
    panel: "#ffffff",
    accentText: "#1c6a43",
    selectedTab: "#f6f6f7",
    destructiveForeground: "#ffffff",
  },
  // Vorteo's light status family, stated so the success token follows it rather than the accent.
  status: { success: "#346340", danger: "#8f3a33", warning: "#6c5131", merged: "#6640a0" },
  signalMarks: "colored",
  projectIcons: "color",
  font: "system",
  shape: SHAPE,
  chrome: "docked",
  affordance: "hairline",
  layout: LAYOUT,
  depth: {
    install: "#e6e6e7",
    workspace: "#eeeeef",
    thread: "#f6f6f7",
    card: "#ffffff",
    subagent: "#ffffff",
  },
};

// What a client without the optional theme fields can show: the eight-colour palette alone.
function paletteOnly(theme: PluginThemeContribution): PluginThemeContribution {
  const { background, foreground, raised, control, border, accent, mutedForeground, ring } =
    theme.colors;
  const colors: PluginThemeColors = {
    background,
    foreground,
    raised,
    control,
    border,
    accent,
    mutedForeground,
    ring,
  };
  return { id: theme.id, name: theme.name, appearance: theme.appearance, colors };
}

export interface ThemePair {
  theme: PluginThemeContribution;
  paletteOnly: PluginThemeContribution;
}

export const THEMES: ThemePair[] = [DARK, LIGHT].map((theme) => ({
  theme,
  paletteOnly: paletteOnly(theme),
}));
