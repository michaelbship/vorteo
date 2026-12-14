import { useVortonTouch } from "@/vorton-touch";
import {
  LIST_ROW_HEIGHT,
  LIST_ROW_SPACING,
  LIST_ROW_TOUCH_HEIGHT,
} from "@/styles/list-row-metrics";

const desktopRow = {
  minHeight: LIST_ROW_HEIGHT,
  paddingTop: 0,
  paddingBottom: 0,
  paddingRight: 8,
  marginBottom: LIST_ROW_SPACING,
};
const touchRow = { ...desktopRow, minHeight: LIST_ROW_TOUCH_HEIGHT };

/**
 * Single-line sidebar row density metrics. Zeroes `paddingTop`/`paddingBottom` because single-line
 * rows rely on vertical centering inside `minHeight`. Multi-line (`flexDirection: "column"`) rows
 * that spread this style must explicitly override `paddingTop` and `paddingBottom` (at least
 * `theme.spacing[2]`) afterward so the bottom text line never sits flush against the hover fill.
 */
export function useSidebarRowDensity() {
  const touch = useVortonTouch();

  return touch ? touchRow : desktopRow;
}
