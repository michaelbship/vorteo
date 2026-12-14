import { COMPACT_SIDEBAR_WIDTH, SIDEBAR_COMPACT_SNAP_WIDTH } from "@/stores/panel-store/state";
import { createContext, useContext } from "react";

// Measured panel width also follows an in-progress drag, without changing preferences.
export const SidebarWidthContext = createContext(Infinity);
export const SIDEBAR_OPTIONAL_MARKS_WIDTH = 280;

export function useSidebarWidth() {
  return useContext(SidebarWidthContext);
}

/** Retained rows use the panel's visible width, rounded down for their spacing budget. */
export function sidebarPresentationWidth(width: number) {
  if (width <= SIDEBAR_COMPACT_SNAP_WIDTH) return COMPACT_SIDEBAR_WIDTH;
  return Math.floor(width);
}
