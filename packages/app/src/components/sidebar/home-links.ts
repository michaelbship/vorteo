import type { LayoutSettingWord } from "@/layout-settings/registry";
import { SIDEBAR_TOOLBAR_GROUP_GAP } from "./sidebar-toolbar-fit";

export type HomeLinks = LayoutSettingWord<"homeLinks">;

/** The three pages the Home bar links to, in the order their icons are drawn. */
export const HOME_PAGES = ["dashboard", "history", "schedules"] as const;
export type HomePage = (typeof HOME_PAGES)[number];

export interface HomeLinksParts {
  /** Pages drawn as icons beside the sidebar toggle. Empty keeps the toolbar's own buttons. */
  pageIcons: readonly HomePage[];
  /** Dashboard as a labelled row at the top of the list. */
  dashboardRow: boolean;
  /** Where the global lists and the header rows of plugins sit. */
  globals: "list-and-footer" | "panel";
  /** Dashboard has no row to find it by, so the command palette offers it. */
  dashboardCommand: boolean;
}

/**
 * What each Home links layout draws. `rows` is the stock sidebar: Dashboard as a row at the top
 * of the list and the global lists in the footer. `icons` draws the pages as icons in the Home
 * bar and lists the globals in a panel above the list. A page hidden in the sidebar items setting
 * shows no icon; Dashboard is not one of those items and always shows.
 */
export function resolveHomeLinksParts(input: {
  homeLinks: HomeLinks;
  hiddenPages?: ReadonlySet<HomePage>;
}): HomeLinksParts {
  if (input.homeLinks === "rows") {
    return {
      pageIcons: [],
      dashboardRow: true,
      globals: "list-and-footer",
      dashboardCommand: false,
    };
  }
  const hidden = input.hiddenPages;
  return {
    pageIcons: HOME_PAGES.filter((page) => page === "dashboard" || !hidden?.has(page)),
    dashboardRow: false,
    globals: "panel",
    dashboardCommand: true,
  };
}

export interface HomeBarInput {
  /** The collapsed rail stacks its buttons; it has no bar to lay out. */
  rail: boolean;
  /** A touch bar. Rows are scarce there, so the page icons keep the bar and no mark is drawn. */
  touch: boolean;
  /** How many page icons are drawn. */
  pageCount: number;
  /** The toolbar's measured width. */
  width: number;
  /** Width kept clear for the window's own buttons at the leading edge. */
  windowInset: number;
  buttonSize: number;
  /** Space between framed buttons; zero for borderless and touch buttons. */
  buttonGap: number;
  /** Settings sits in the trailing group when it fits. */
  showSettings: boolean;
  /** Floating built-in themes keep a single-row toolbar instead of dropping page icons below. */
  allowMultiRow?: boolean;
}

export interface HomeBarLayout {
  /** `inline`: icons beside the toggle. `below`: their own row under the bar. `rail`: stacked. */
  placement: "inline" | "below" | "rail";
  /** The quiet mark at the bar's centre. It never shares the bar with the page icons. */
  centerMark: boolean;
}

/** Half the clear space kept around the centred mark. */
const CENTER_MARK_CLEARANCE = 16;

function groupWidth(count: number, buttonSize: number, gap: number): number {
  return count * buttonSize + Math.max(0, count - 1) * gap;
}

/**
 * Where the Home bar puts its page icons and whether it shows its centred mark. The mark and the
 * page icons never share a bar, so the mark is never mistaken for one more button.
 *
 * - A touch bar draws no mark; the icons sit beside the toggle.
 * - A pointer bar keeps the mark at its centre, where the toggle and the trailing group clear it
 *   and the window's own buttons are not in the bar, and the icons take a row of their own.
 * - Without a mark the icons stay beside the toggle while both groups fit side by side.
 *
 * Whatever the width, the icons drop to their own row before they would overlap: no page is ever
 * dropped.
 */
export function resolveHomeBarLayout(input: HomeBarInput): HomeBarLayout {
  if (input.rail) return { placement: "rail", centerMark: false };
  if (input.allowMultiRow === false) return { placement: "inline", centerMark: false };
  const trailing = groupWidth(2 + Number(input.showSettings), input.buttonSize, input.buttonGap);
  const toggleOnly = groupWidth(1, input.buttonSize, input.buttonGap);
  const centerMark =
    !input.touch &&
    input.windowInset <= 0 &&
    input.width >= (Math.max(toggleOnly, trailing) + CENTER_MARK_CLEARANCE) * 2;
  if (centerMark) return { placement: "below", centerMark: true };
  const leading =
    input.windowInset + groupWidth(1 + input.pageCount, input.buttonSize, input.buttonGap);
  const fits = input.width >= leading + trailing + SIDEBAR_TOOLBAR_GROUP_GAP;
  return { placement: fits ? "inline" : "below", centerMark: false };
}
