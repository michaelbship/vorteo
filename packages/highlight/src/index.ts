export type { HighlightStyle, HighlightToken } from "./types.js";
export {
  getLanguageForFile,
  getParserForFile,
  isLanguageSupported,
  getSupportedExtensions,
} from "./parsers.js";
export { createCodeMirrorHighlightStyle } from "./syntax-roles.js";
export { highlightCode, highlightCodeInSteps, highlightLine } from "./highlighter.js";
export type { SyntaxThemeId, SyntaxThemeOption, SyntaxColors } from "./colors-entry.js";
export {
  darkHighlightColors,
  lightHighlightColors,
  SYNTAX_THEME_IDS,
  SYNTAX_THEME_OPTIONS,
  isSyntaxThemeId,
  resolveSyntaxColors,
} from "./colors-entry.js";
export { highlightCodeWithBudget, HIGHLIGHT_MAX_SOURCE_BYTES } from "./budgeted-highlighter.js";
