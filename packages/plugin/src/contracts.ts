import type { PluginText } from "./text.js";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { PluginSerializableIcon } from "./icons.js";
import type { PluginRpcContract } from "./rpc.js";

export interface PluginTheme {
  readonly colors: {
    readonly surface0: string;
    readonly surface1: string;
    readonly surface2: string;
    readonly border: string;
    readonly foreground: string;
    readonly foregroundMuted: string;
    readonly accent: string;
    readonly accentForeground: string;
    readonly statusSuccess: string;
    readonly statusWarning: string;
    readonly statusDanger: string;
  };
}

export interface PluginWorkspaceSnapshot {
  readonly id: string;
  readonly projectId: string;
  readonly projectDisplayName: string;
  readonly projectRootPath: string;
  readonly directory: string;
  readonly projectKind: "git" | "non_git" | "directory";
  readonly kind: "directory" | "local_checkout" | "checkout" | "worktree";
  readonly name: string;
  readonly title: string | null;
  readonly status: "needs_input" | "failed" | "running" | "attention" | "done";
  readonly statusEnteredAt: string | null;
  readonly archivingAt: string | null;
  readonly diffStat: { readonly additions: number; readonly deletions: number } | null;
}

export interface PluginAgentSnapshot {
  readonly id: string;
  readonly workspaceId: string;
  readonly provider: string;
  readonly status: "initializing" | "idle" | "running" | "error" | "closed";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastActivityAt: string;
  readonly title: string | null;
  readonly cwd: string;
  readonly model: string | null;
  readonly currentModeId: string | null;
  readonly thinkingOptionId: string | null;
  readonly requiresAttention: boolean;
  readonly attentionReason: "finished" | "error" | "permission" | null;
  readonly parentAgentId: string | null;
  readonly labels: Readonly<Record<string, string>>;
}

export interface PluginThemeColors {
  background: string;
  foreground: string;
  raised: string;
  control: string;
  border: string;
  accent?: string;
  mutedForeground: string;
  ring: string;
  /** Navigation and floating cards. Defaults to `background` (dark) or `control` (light). */
  sidebar?: string;
  /** Secondary buttons, selected segments, status pills and meter tracks. Defaults to `border`. */
  fill?: string;
  /** Secondary button hover and the light sidebar's selected row. Defaults to `ring`. */
  strongFill?: string;
  /** Outline button borders. Defaults to `border`. */
  strongBorder?: string;
  /**
   * Accent-colored text in dark themes and, unless `accentHover` is set, the primary button's
   * hover fill. Defaults to `accent`.
   */
  accentBright?: string;
  /** The primary button's hover fill, under `accentForeground`. Defaults to `accentBright`. */
  accentHover?: string;
  /** Text and icons on accent fills. Defaults to `background`. */
  accentForeground?: string;
  /** The quietest text and passive chrome. Defaults to `ring`. */
  faintForeground?: string;
  /** Destructive buttons and text. Defaults to the built-in red for the appearance. */
  destructive?: string;
  /** Terminal ANSI black. Defaults to `control` (dark) or `foreground` (light). */
  terminalBlack?: string;
  /** Terminal ANSI bright black, which shells use for dim text. Defaults to `ring`. */
  terminalBrightBlack?: string;
  /** The selected sidebar row and the active workspace tab. Defaults to the theme's selected grey. */
  selection?: string;
  /** Cards in the card column. Defaults to `sidebar`. */
  panel?: string;
  /**
   * Accent-colored text, when neither the accent nor `accentBright` reads well as text. Defaults
   * to `accent` (light) or `accentBright` (dark).
   */
  accentText?: string;
  /** A hovered sidebar row, when the derived hover is too close to `sidebar`. */
  sidebarHover?: string;
  /**
   * The active workspace tab, when it differs from the selected sidebar row. Defaults to
   * `selection`. With `chrome: "docked"` the active tab takes the thread's shade instead, so it
   * joins the thread below it.
   */
  selectedTab?: string;
  /** Text and icons on destructive buttons. Defaults to the built-in value for the appearance. */
  destructiveForeground?: string;
}

/** Status hues for success, danger, warning and merged signals; badge tints derive from them. */
export interface PluginThemeStatusColors {
  success: string;
  danger: string;
  warning: string;
  merged: string;
  /**
   * The mark of a thread paused until its account's usage resets. Defaults to the warning mark
   * colour. The first agent-state mark colour a theme can set.
   */
  held?: string;
}

/**
 * Five surface shades, from the outside of the app to the innermost card: the window (`install`),
 * the sidebar and tab row (`workspace`), the conversation (`thread`), a card (`card`) and a card
 * inside a card, such as a helper's (`subagent`). All five are required together, and each must be
 * opaque (an eight-digit colour only with an `ff` alpha), because text sits on them.
 */
export interface PluginThemeDepthColors {
  install: string;
  workspace: string;
  thread: string;
  card: string;
  subagent: string;
}

/**
 * Desktop chrome sizes in CSS pixels. Each field is optional and may only shrink its default:
 * heights stay between 24 and the default, the header stays at least 28 and as tall as the
 * controls and tabs inside it, and radii and tab spacing stay between 0 and the default. Touch and
 * narrow windows ignore the shape. On pointer layouts the heights grow with the interface text
 * size, never past the default.
 */
export interface PluginThemeShape {
  /** Corner radius of the floating panels (sidebar, card column) and conversation task cards. Default 16. */
  panelRadius?: number;
  /** Corner radius of icon buttons, toolbar and sidebar footer buttons, split buttons and the settings search field. Default 16. */
  controlRadius?: number;
  /**
   * Height of the sidebar toolbar and footer buttons and the settings search field. The sidebar
   * toolbar row is this plus 4px; its bottom rule lines up with page headers only when
   * `headerHeight` is this plus 4, as the defaults are. Default 44.
   */
  sidebarControlHeight?: number;
  /**
   * Height of the top toolbar: the workspace tab row, the settings sidebar header, the card column
   * header and the header row of full-screen pages on desktop (the workspace, new workspace and
   * plugin pages). Default 48.
   */
  headerHeight?: number;
  /** Height of the split buttons in the top toolbar and the workspace menu target. Default 40. */
  splitButtonHeight?: number;
  /** Height of a workspace tab. Default 44. */
  tabHeight?: number;
  /** Corner radius of a workspace tab. Default fully rounded. */
  tabRadius?: number;
  /** Horizontal padding inside a workspace tab. Default 12. */
  tabPaddingHorizontal?: number;
  /** Gap between a workspace tab's icon and its label. The gap between tabs is fixed. Default 10. */
  tabContentGap?: number;
}

/**
 * Layout a theme suggests: where things sit, apart from how they are painted. A suggestion applies
 * to a setting only while the user has not set it on their device, and the first word of each is
 * the layout the app has without it. A setting or word this version does not know is ignored.
 */
export interface PluginThemeLayout {
  /** Dashboard, History and Schedules as rows, or as icons over a panel of app-wide lists. */
  homeLinks?: "rows" | "icons";
  /** A thread's status as a word, or as a mark alone on a lit tree line. */
  sidebarRows?: "word" | "mark";
  /** A workspace's threads most urgent first, or newest first and never moving. */
  threadOrder?: "urgency" | "newest";
  /** A sidebar row picked up as soon as it moves, or after a press and hold. */
  rowDrag?: "atOnce" | "pressAndHold";
  /** The composer on small screens: docked with card tiles above, or floating with a row of cards. */
  composer?: "docked" | "floating";
}

export interface PluginThemeContribution<Text extends PluginText = string> {
  id: string;
  name: Text;
  appearance: "light" | "dark";
  colors: PluginThemeColors;
  /** Defaults to the built-in status family for the appearance. */
  status?: PluginThemeStatusColors;
  /**
   * Diff stats, CI and service footnotes, the merged glyph and the context meter. Default `muted`.
   * Agent-state marks keep the built-in status mark colours, except the held mark (`status.held`).
   */
  signalMarks?: "muted" | "colored";
  /** Project icon artwork in color or grayscale. Default `monochrome`. */
  projectIcons?: "monochrome" | "color";
  /** Vorteo's own typeface or the platform's interface font. Default `app`. */
  font?: "app" | "system";
  shape?: PluginThemeShape;
  /**
   * How panels sit in the window. Default `floating`: panels float with a gap and rounded corners.
   * `docked`: panels sit flush, separated by 1px lines, and the tab row and headers take the
   * sidebar tone. Only the frame changes; every control stays where it is.
   */
  chrome?: "floating" | "docked";
  /**
   * How clickable controls look at rest. Default `stock`: borderless until hovered. `hairline`:
   * a quiet 1px frame at rest, and passive counts and badges go flat.
   */
  affordance?: "stock" | "hairline";
  /**
   * Declared depth shades. Cards take the shade of their level and, in light themes, a soft lift.
   * Left out, every level keeps the surface it has today and every card the one card surface.
   */
  depth?: PluginThemeDepthColors;
  /** Suggested layout settings; see `PluginThemeLayout`. Default: none. */
  layout?: PluginThemeLayout;
}

export interface PluginAttachmentSourceContribution<Text extends PluginText = string> {
  id: string;
  title: Text;
  icon: PluginSerializableIcon;
  pickerTitle: Text;
  searchPlaceholder: Text;
  search: PluginRpcContract;
}

export type PluginTimelineData = JsonValue;

export interface PluginTimelineItem {
  type: "plugin";
  id?: string;
  kind: string;
  version: number;
  data: PluginTimelineData;
}

export interface PluginTimelineTransformResult {
  items: PluginTimelineItem[];
}

export type PluginCleanup = () => void | Promise<void>;
