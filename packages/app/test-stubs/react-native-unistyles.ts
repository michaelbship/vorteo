import { lightHighlightColors } from "@getpaseo/highlight";

// Generated from the app's light theme (src/styles/theme.ts, lightTheme.colors): every colour
// key the hand-picked values below do not set. theme-stub-coverage.test.ts lists any that are
// missing, with their values.
const lightThemeColours = {
  surface0: "#e2e2ee",
  surface4: "rgba(0,0,40,0.22)",
  surfaceDiffEmpty: "#e8e8f1",
  surfaceSidebar: "#eeeef6",
  surfaceSidebarHover: "#f0f0f8",
  surfaceSidebarSelected: "#e2e2ee",
  surfaceSelectedTab: "#eeeef6",
  surfacePanel: "#eeeef6",
  surfaceWorkspace: "#e2e2ee",
  interactionHighlight: "rgba(0, 0, 0, 0.06)",
  foregroundExtraMuted: "#5f5f9c",
  footnoteSuccess: "#5f5f9c",
  footnoteDanger: "#5f5f9c",
  footnoteWarning: "#5f5f9c",
  glyphSuccess: "#4a4a84",
  glyphDanger: "#4a4a84",
  glyphWarning: "#4a4a84",
  glyphMerged: "#4a4a84",
  artworkFilter: "grayscale(1)",
  divider: "rgba(0,0,40,0.05500000000000001)",
  accentSubtle: "rgba(10, 95, 189, 0.13)",
  accentSubtleHovered: "rgba(10, 95, 189, 0.2)",
  accentBright: "#1672c8",
  accentText: "#0a5fbd",
  success: "#346340",
  successForeground: "#ffffff",
  background: "#e2e2ee",
  popover: "#e2e2ee",
  popoverForeground: "#16163a",
  primary: "#16163a",
  primaryForeground: "#e2e2ee",
  secondary: "#eeeef6",
  secondaryForeground: "#16163a",
  muted: "#eeeef6",
  mutedForeground: "#4a4a84",
  accentBorder: "rgba(0,0,40,0.22)",
  input: "#eeeef6",
  ring: "#0a5fbd",
  diffAddition: "#15803d",
  diffDeletion: "#b91c1c",
  terminal: {
    background: "#e2e2ee",
    foreground: "#16163a",
    cursor: "#16163a",
    cursorAccent: "#e2e2ee",
    selectionBackground: "rgba(0, 0, 0, 0.15)",
    selectionForeground: "#16163a",
    black: "#353540",
    red: "#dc2626",
    green: "#16a34a",
    yellow: "#ca8a04",
    blue: "#2563eb",
    magenta: "#9333ea",
    cyan: "#0891b2",
    white: "#ffffff",
    brightRed: "#ef4444",
    brightGreen: "#22c55e",
    brightYellow: "#f59e0b",
    brightBlue: "#3b82f6",
    brightMagenta: "#a855f7",
    brightCyan: "#06b6d4",
    brightWhite: "#fafafa",
    brightBlack: "#5f5f69",
  },
  palette: {
    black: "#000000",
    zinc: {
      50: "#fafafa",
      100: "#f4f4f5",
      200: "#e4e4e7",
      300: "#d4d4d8",
      400: "#a1a1aa",
      500: "#71717a",
      700: "#3f3f46",
      800: "#27272a",
      850: "#1a1a1d",
      900: "#18181b",
      950: "#121214",
    },
    gray: {
      50: "#f9fafb",
      100: "#f3f4f6",
      200: "#e5e7eb",
      300: "#d1d5db",
      400: "#9ca3af",
      500: "#6b7280",
      600: "#4b5563",
      700: "#374151",
      800: "#1f2937",
      900: "#111827",
    },
    slate: {
      200: "#e2e8f0",
    },
    blue: {
      50: "#eff6ff",
      100: "#dbeafe",
      200: "#bfdbfe",
      400: "#60a5fa",
      500: "#3b82f6",
      600: "#2563eb",
      700: "#1d4ed8",
      800: "#1e40af",
      900: "#1e3a8a",
      950: "#172554",
    },
    green: {
      100: "#dcfce7",
      200: "#bbf7d0",
      400: "#4ade80",
      600: "#16a34a",
      800: "#166534",
      900: "#14532d",
    },
    red: {
      100: "#fee2e2",
      200: "#fecaca",
      500: "#ef4444",
      900: "#7f1d1d",
    },
    teal: {
      200: "#99f6e4",
    },
    amber: {
      700: "#b45309",
    },
    yellow: {
      400: "#fbbf24",
    },
    purple: {
      500: "#a855f7",
      600: "#9333ea",
    },
    orange: {
      500: "#f97316",
      600: "#ea580c",
    },
  },
};

/** The theme every component gets in tests; theme-stub-coverage.test.ts keeps its colours complete. */
export const testTheme = {
  colorScheme: "light",
  colors: {
    ...lightThemeColours,
    syntax: lightHighlightColors,
    foreground: "#111111",
    foregroundMuted: "#666666",
    statusSuccess: "#15803d",
    statusDanger: "#b91c1c",
    statusWarning: "#d97706",
    statusMerged: "#7c3aed",
    // Same rule as the real theme: the status color at 12%.
    statusSuccessTint: "#15803d1f",
    statusDangerTint: "#b91c1c1f",
    statusWarningTint: "#d977061f",
    // The light band's values, so a test can name the colour it expects.
    statusDotSuccess: "#299f51",
    statusDotDanger: "#f12e2f",
    statusDotWarning: "#b37824",
    statusDotRunning: "#268ae0",
    accent: "#2563eb",
    accentForeground: "#ffffff",
    destructive: "#dc2626",
    destructiveForeground: "#ffffff",
    surface1: "#fafafa",
    surface2: "#f4f4f5",
    surface3: "#e4e4e7",
    border: "#e4e4e7",
    borderAccent: "#a1a1aa",
    palette: {
      ...lightThemeColours.palette,
      amber: { ...lightThemeColours.palette.amber, 500: "#f59e0b" },
      blue: { ...lightThemeColours.palette.blue, 300: "#93c5fd" },
      green: { ...lightThemeColours.palette.green, 500: "#22c55e" },
      red: { ...lightThemeColours.palette.red, 300: "#fca5a5", 600: "#dc2626", 800: "#991b1b" },
      zinc: { ...lightThemeColours.palette.zinc, 600: "#52525b" },
      white: "#ffffff",
    },
  },
  borderWidth: { 1: 1 },
  shape: {
    panelRadius: 16,
    controlRadius: 16,
    sidebarControlHeight: 44,
    headerHeight: 48,
    splitButtonHeight: 40,
    tabHeight: 44,
    tabRadius: 9999,
    tabPaddingHorizontal: 12,
    tabContentGap: 10,
  },
  spacing: [0, 4, 8, 12, 16, 20, 24, 28, 32],
  fontSize: {
    xs: 12,
    sm: 14,
    base: 16,
  },
  fontFamily: {
    ui: "sans-serif",
    mono: "monospace",
  },
  fontWeight: {
    normal: "400",
    medium: "500",
  },
  borderRadius: {
    base: 4,
    md: 6,
    lg: 8,
    xl: 12,
    full: 9999,
  },
  iconSize: { sm: 16, md: 20 },
  opacity: { 50: 0.5 },
  shadow: {
    sm: {
      shadowColor: "rgba(0, 0, 0, 0.02)",
      shadowOffset: { width: 0, height: 2 },
      shadowRadius: 8,
      elevation: 2,
    },
    md: {
      shadowColor: "rgba(0, 0, 0, 0.04)",
      shadowOffset: { width: 0, height: 4 },
      shadowRadius: 16,
      elevation: 4,
    },
    lg: {
      shadowColor: "rgba(0, 0, 0, 0.08)",
      shadowOffset: { width: 0, height: 8 },
      shadowRadius: 24,
      elevation: 8,
    },
  },
};

type StyleFactory<T> = (theme: typeof testTheme) => T;

function isStyleFactory<T>(styles: T | StyleFactory<T>): styles is StyleFactory<T> {
  return typeof styles === "function";
}

// The app's breakpoints (src/styles/unistyles.ts), widest first.
const BREAKPOINTS: [string, number][] = [
  ["xl", 1200],
  ["lg", 992],
  ["md", 600],
  ["sm", 576],
  ["xs", 0],
];
const BREAKPOINT_NAMES = new Set(BREAKPOINTS.map(([name]) => name));

function isBreakpointValue(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => BREAKPOINT_NAMES.has(key));
}

/** Picks a breakpoint value for the window's width, the way Unistyles does at runtime. */
function resolveBreakpointValue(value: Record<string, unknown>): unknown {
  const width = typeof window === "undefined" ? 0 : window.innerWidth;
  for (const [name, minWidth] of BREAKPOINTS) {
    if (width >= minWidth && name in value) return value[name];
  }
  return undefined;
}

function resolveStyle(style: unknown): unknown {
  if (typeof style === "function") {
    return (...args: unknown[]) => resolveStyle(style(...args));
  }
  if (typeof style !== "object" || style === null || Array.isArray(style)) return style;
  return Object.fromEntries(
    Object.entries(style).map(([key, value]) => [
      key,
      isBreakpointValue(value) ? resolveBreakpointValue(value) : value,
    ]),
  );
}

function resolveStyles<T>(styles: T): T {
  if (typeof styles !== "object" || styles === null) return styles;
  return Object.fromEntries(
    Object.entries(styles).map(([name, style]) => [name, resolveStyle(style)]),
  ) as T;
}

export const StyleSheet = {
  create: <T>(styles: T | StyleFactory<T>): T =>
    resolveStyles(isStyleFactory(styles) ? styles(testTheme) : styles),
};

// Drops the second argument, the theme-to-props mapping: a component that takes its colours that
// way gets none here (the Switch's animated track throws, so browser tests stand in for Switch).
// Loose end test-stub-withunistyles-drops-mapping; closing it runs 682 mappings in tests.
export const withUnistyles = <T>(Component: T): T => Component;

export const useUnistyles = () => ({
  theme: testTheme,
  rt: {},
  breakpoint: undefined,
});

export const UnistylesRuntime = {
  setTheme: () => undefined,
  themeName: "light",
};
