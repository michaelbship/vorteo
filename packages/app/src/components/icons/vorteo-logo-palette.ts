import type { Theme } from "@/styles/theme";
import { opaqueHexColor } from "@/utils/color";

export interface LogoPalette {
  mode: "rainbow" | "white" | "gradient";
  start: string;
  end: string;
}
const palettes: Record<string, LogoPalette> = {
  "starship-light": { mode: "rainbow", start: "#2456b8", end: "#b32672" },
  "starship-dark": { mode: "white", start: "#ffffff", end: "#c7c7cc" },
  scriptorium: { mode: "gradient", start: "#86684a", end: "#3f2b1c" },
  midas: { mode: "gradient", start: "#f3dfad", end: "#d0b078" },
  ember: { mode: "gradient", start: "#ffd0a8", end: "#e99468" },
  neon: { mode: "gradient", start: "#bba4ff", end: "#69c8ff" },
};

/**
 * Built-in appearances have their own logo. A theme without one (a plugin theme) draws a gradient
 * from its text colour to its accent text: always in dark themes, where accent text defaults to
 * the bright accent, and in light themes only when the theme sets an accent text of its own;
 * otherwise light themes keep Starship Light's logo. Colours are compared, not their spelling.
 */
export function logoPalette(theme: Theme): LogoPalette {
  const own = palettes[theme.appearance?.id ?? ""];
  if (own) return own;
  const { foreground, accent, accentText } = theme.colors;
  if (theme.colorScheme === "light" && sameColor(accentText, accent)) {
    return palettes["starship-light"];
  }
  // The startup splash remembers the logo and accepts six-digit colours only.
  return { mode: "gradient", start: sixDigit(foreground), end: sixDigit(accentText) };
}

/** The six-digit form of a hex colour; anything else comes back as it is. */
function sixDigit(color: string): string {
  try {
    return opaqueHexColor(color).toLowerCase();
  } catch {
    return color;
  }
}

/** Whether two hex colours are the same colour, whatever their case or digit count. */
function sameColor(a: string, b: string): boolean {
  return a === b || sixDigit(a) === sixDigit(b);
}
