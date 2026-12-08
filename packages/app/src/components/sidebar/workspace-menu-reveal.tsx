import type { ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { groupHoverStyle } from "@/styles/hover";
import type { SidebarSurfaceBackdrop } from "@/styles/surface-backdrop";
import { useVortonTouch } from "@/vorton-touch";
import { useSidebarActionSize } from "./use-sidebar-action-size";

/**
 * CSS hover group for a workspace row. Mark the row's outer hover target with
 * `hoverGroup(SIDEBAR_WORKSPACE_HOVER_GROUP)`; the title and the kebab follow it in CSS, so they
 * settle when the list reflows under a resting cursor. See docs/hover.md.
 */
export const SIDEBAR_WORKSPACE_HOVER_GROUP = "sidebar-workspace";

/** How strongly a resting row draws its kebab; it reaches full strength while the row is hovered. */
const RESTING_MENU_OPACITY = 0.5;

/** The row's trailing marks, then the kebab in a place of its own at the row's edge. */
export function SidebarWorkspaceTrailingActionSlot({ children }: { children: ReactNode }) {
  return (
    <View style={styles.trailingRail} testID="sidebar-trailing-rail">
      {children}
    </View>
  );
}

export function SidebarWorkspaceMenuReveal({
  visible,
  reserved = false,
  pinned = false,
  backdrop,
  children,
}: {
  /** The row offers the kebab. */
  visible: boolean;
  /** Keep the kebab's place while it is not offered, so the row's marks do not move. */
  reserved?: boolean;
  /** The kebab's menu is open, so it stays at full strength after the pointer leaves the row. */
  pinned?: boolean;
  backdrop: SidebarSurfaceBackdrop;
  children: ReactNode;
}) {
  const actionSize = useSidebarActionSize();
  const touch = useVortonTouch();
  // The kebab sits after the trailing marks, never over them, and is always there: laid over
  // the marks it hid the last one while the pointer was on the row, so that mark could be
  // neither read nor pressed. A resting row draws it quietly.
  if (!visible) {
    return reserved && !touch ? (
      <View
        pointerEvents="none"
        style={[styles.menuSlot, actionSize]}
        testID="sidebar-menu-space"
      />
    ) : null;
  }
  return (
    <View
      testID="sidebar-menu-backdrop"
      style={[
        styles.menuSlot,
        styles.menuBackdrop(backdrop),
        !touch && !pinned && styles.menuResting,
        actionSize,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  trailingRail: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    minWidth: 0,
  },
  menuSlot: {
    flexShrink: 0,
    marginLeft: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  menuBackdrop: (backdrop: SidebarSurfaceBackdrop) => ({
    backgroundColor: theme.colors[backdrop],
  }),
  menuResting: {
    opacity: RESTING_MENU_OPACITY,
    ...groupHoverStyle(SIDEBAR_WORKSPACE_HOVER_GROUP, { opacity: 1 }),
  },
}));
