// The `@getpaseo/highlight/colors` entry: syntax palettes and theme choices
// without the highlighter. App theme, appearance and settings code loads on
// every start; importing these from the package root would also load every
// grammar the highlighter parses with. Keep this file free of parser imports.
export type { HighlightStyle } from "./types.js";
export { darkHighlightColors, lightHighlightColors } from "./colors.js";
export type { SyntaxThemeId, SyntaxThemeOption, SyntaxColors } from "./themes.js";
export {
  SYNTAX_THEME_IDS,
  SYNTAX_THEME_OPTIONS,
  isSyntaxThemeId,
  resolveSyntaxColors,
} from "./themes.js";
