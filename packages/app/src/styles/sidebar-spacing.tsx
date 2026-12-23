import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { LayoutChangeEvent } from "react-native";
import { DOCKED_PANEL_INSET, FLOATING_PANEL_INSET } from "@/styles/floating-panel";
import {
  SIDEBAR_TOUCH_CONTROL_HEIGHT,
  useIsDockedChrome,
  useThemeDimension,
} from "@/appearance/shape";
import { SPACING, VORTON_SHAPE } from "@/styles/theme";
import { useVortonTouch } from "@/vorton-touch";
import { panelHeaderInset, usePanelSpacing } from "./use-panel-spacing";

/** The floating sidebar's border, above its padding. */
const SIDEBAR_BORDER_WIDTH = 1;

/**
 * Where the sidebar's toolbar rule falls from the window's top: the floating panel's offset, its
 * border, its animated inset, then the toolbar. Page headers end exactly there.
 */
function pageHeaderHeightFor(
  inset: number,
  controlHeight = VORTON_SHAPE.sidebarControlHeight,
): number {
  return FLOATING_PANEL_INSET + SIDEBAR_BORDER_WIDTH + inset + controlHeight + SPACING[1];
}

const SidebarSpacingContext = createContext({
  inset: 2,
  headerHeight: VORTON_SHAPE.headerHeight + 4,
  pageHeaderHeight: pageHeaderHeightFor(2),
  onLayout: (_event: LayoutChangeEvent) => {},
  setCompact: (_compact: boolean) => {},
});

/** One animation clock keeps navigation padding, tabs and workspace actions aligned. */
export function SidebarSpacingProvider({ children }: { children: ReactNode }) {
  const { inset, onLayout } = usePanelSpacing();
  const [compact, setCompact] = useState(false);
  const headerHeight = useThemeDimension("headerHeight");
  const sidebarControlHeight = useThemeDimension("sidebarControlHeight");
  const docked = useIsDockedChrome();
  const touch = useVortonTouch();
  const controlHeight = touch ? SIDEBAR_TOUCH_CONTROL_HEIGHT : sidebarControlHeight;
  const value = useMemo(
    () => ({
      // Docked panels sit flush: headers are the theme's header height, with no panel offset.
      inset: docked ? DOCKED_PANEL_INSET : inset,
      headerHeight: docked
        ? headerHeight
        : headerHeight + (compact ? 0 : panelHeaderInset(inset) * 2),
      pageHeaderHeight: docked ? headerHeight : pageHeaderHeightFor(inset, controlHeight),
      onLayout,
      setCompact,
    }),
    [docked, inset, onLayout, compact, headerHeight, controlHeight],
  );
  return <SidebarSpacingContext.Provider value={value}>{children}</SidebarSpacingContext.Provider>;
}

export const useSidebarSpacing = () => useContext(SidebarSpacingContext);
