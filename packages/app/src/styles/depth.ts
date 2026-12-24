import { opaqueHexColor, parseHexColor } from "@/utils/color";

/**
 * Five surface levels, from the outside of the app to the innermost card: the window behind
 * everything (`install`), the sidebar and tab row (`workspace`), the conversation (`thread`), a
 * card in it (`card`) and a card inside a card, such as a helper's (`subagent`).
 *
 * A theme opts in by declaring all five shades. A theme that does not keeps its own surfaces:
 * every level aliases the surface that part of the app already paints, and every card keeps the
 * one card surface, whatever its level.
 */
export const SURFACE_DEPTH_LEVELS = ["install", "workspace", "thread", "card", "subagent"] as const;

export type SurfaceDepthLevel = (typeof SURFACE_DEPTH_LEVELS)[number];

export type DeclaredDepth = Record<SurfaceDepthLevel, string>;

/** The depth shades as surface backdrops, for status rings and scrims painted over them. */
export type DepthBackdropToken =
  | "depthInstall"
  | "depthWorkspace"
  | "depthThread"
  | "depthCard"
  | "depthSubagent";

export interface DepthShadow {
  readonly shadowColor: string;
  /** The colour carries the alpha; iOS still needs an opacity, which defaults to zero there. */
  readonly shadowOpacity: number;
  readonly shadowOffset: { readonly width: number; readonly height: number };
  readonly shadowRadius: number;
  readonly elevation: number;
}

/** Whether a theme declared depth, and the lift its cards and active tab take from it. */
export interface ThemeDepth {
  readonly declared: boolean;
  readonly cardShadow: DepthShadow;
  readonly subagentShadow: DepthShadow;
  readonly cardWebBoxShadow: string;
  readonly subagentWebBoxShadow: string;
  readonly tabWebBoxShadow: string;
}

export const FLAT_SHADOW: DepthShadow = {
  shadowColor: "transparent",
  shadowOpacity: 0,
  shadowOffset: { width: 0, height: 0 },
  shadowRadius: 0,
  elevation: 0,
};

/** Flat shadow override for card surfaces in classic themes (removes RN + web drop shadows). */
export const CARD_NO_SHADOW = {
  ...FLAT_SHADOW,
  _web: { boxShadow: "none" },
} as const;

/** No declared depth: cards and tabs stay flat, as they always have. */
export const UNDECLARED_DEPTH: ThemeDepth = {
  declared: false,
  cardShadow: FLAT_SHADOW,
  subagentShadow: FLAT_SHADOW,
  cardWebBoxShadow: "none",
  subagentWebBoxShadow: "none",
  tabWebBoxShadow: "none",
};

// Light themes lift cards and the active tab off the page; dark themes separate them by shade alone.
const LIGHT_DEPTH: ThemeDepth = {
  declared: true,
  cardShadow: {
    shadowColor: "rgba(0, 0, 0, 0.04)",
    shadowOpacity: 1,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
    elevation: 1,
  },
  subagentShadow: {
    shadowColor: "rgba(0, 0, 0, 0.05)",
    shadowOpacity: 1,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 4,
    elevation: 2,
  },
  cardWebBoxShadow: "0 1px 2px rgba(0, 0, 0, 0.04)",
  subagentWebBoxShadow: "0 1px 4px rgba(0, 0, 0, 0.05)",
  tabWebBoxShadow: "0 1px 2px rgba(0, 0, 0, 0.05)",
};

// A light theme whose card and subagent shades are equal lifts the inner card as paper instead.
const LIGHT_PAPER_DEPTH: ThemeDepth = {
  ...LIGHT_DEPTH,
  subagentShadow: {
    shadowColor: "rgba(0, 0, 0, 0.07)",
    shadowOpacity: 1,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 6,
    elevation: 3,
  },
  subagentWebBoxShadow: "0 2px 6px rgba(0, 0, 0, 0.07), inset 0 1px 0 rgba(255, 255, 255, 0.9)",
};

const DARK_DEPTH: ThemeDepth = { ...UNDECLARED_DEPTH, declared: true };

/** The paper card's edge, so a white card on a white card still has an outline. */
const PAPER_SUBAGENT_BORDER = "#d4d4da";
/** A faint light edge for panels on a near-black window, where a dark border disappears. */
const NEAR_BLACK_PANEL_EDGE = "rgba(255, 255, 255, 0.12)";
const NEAR_BLACK_LUMINANCE = 0.008;

function relativeLuminance(hex: string): number {
  const rgb = parseHexColor(hex);
  if (!rgb) throw new TypeError(`Expected a hex color, received ${hex}`);
  const [r, g, b] = rgb.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

interface DepthInput {
  colorScheme: "light" | "dark";
  declared: DeclaredDepth | undefined;
  surface0: string;
  surfaceSidebar: string;
  surfacePanel: string;
  border: string;
}

/** The depth tokens for a theme's colours, and its card and tab lift. */
export function resolveThemeDepth({
  colorScheme,
  declared,
  surface0,
  surfaceSidebar,
  surfacePanel,
  border,
}: DepthInput) {
  if (!declared) {
    return {
      depth: UNDECLARED_DEPTH,
      colors: {
        depthInstall: surfaceSidebar,
        depthWorkspace: surfaceSidebar,
        depthThread: surface0,
        depthCard: surfacePanel,
        depthSubagent: surfacePanel,
        depthInstallBorder: border,
        depthWorkspaceBorder: border,
        depthCardBorder: border,
        depthSubagentBorder: border,
      },
    };
  }
  const shade = (level: SurfaceDepthLevel) => opaqueHexColor(declared[level]).toLowerCase();
  const light = colorScheme === "light";
  const paper = light && shade("subagent") === shade("card");
  const nearBlack = !light && relativeLuminance(shade("workspace")) < NEAR_BLACK_LUMINANCE;
  const panelBorder = nearBlack ? NEAR_BLACK_PANEL_EDGE : border;
  let depth = DARK_DEPTH;
  if (light) depth = paper ? LIGHT_PAPER_DEPTH : LIGHT_DEPTH;
  return {
    depth,
    colors: {
      depthInstall: shade("install"),
      depthWorkspace: shade("workspace"),
      depthThread: shade("thread"),
      depthCard: shade("card"),
      depthSubagent: shade("subagent"),
      depthInstallBorder: panelBorder,
      depthWorkspaceBorder: panelBorder,
      depthCardBorder: border,
      depthSubagentBorder: paper ? PAPER_SUBAGENT_BORDER : border,
    },
  };
}
