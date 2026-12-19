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
  return { mode: "gradient", start: foreground, end: accentText };
}

/** Whether two hex colours are the same colour, whatever their case or digit count. */
function sameColor(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return opaqueHexColor(a).toLowerCase() === opaqueHexColor(b).toLowerCase();
  } catch {
    return false;
  }
}
