import type { ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { revealOnGroupHover } from "@/styles/hover";
import { LIST_ROW_ACTION_SIZE } from "@/styles/list-row-metrics";
import type { SidebarSurfaceBackdrop } from "@/styles/surface-backdrop";
import { useVortonTouch } from "@/vorton-touch";
import { useSidebarActionSize } from "./use-sidebar-action-size";

/**
 * CSS hover group for a workspace row. Mark the row's outer hover target with
 * `hoverGroup(SIDEBAR_WORKSPACE_HOVER_GROUP)`; the title and the kebab follow it in CSS, so they
 * settle when the list reflows under a resting cursor. See docs/hover.md.
 */
export const SIDEBAR_WORKSPACE_HOVER_GROUP = "sidebar-workspace";

/** The row's trailing marks, then the kebab's place at the row's edge. */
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
  /** The row offers the kebab. On hover-capable layouts CSS shows it while the row is hovered. */
  visible: boolean;
  /** Keep the kebab's place while it is not offered, so the row's marks do not move. */
  reserved?: boolean;
  /** The kebab's menu is open, so the kebab stays shown after the pointer leaves the row. */
  pinned?: boolean;
  backdrop: SidebarSurfaceBackdrop;
  children: ReactNode;
}) {
  const actionSize = useSidebarActionSize();
  const touch = useVortonTouch();
  // The kebab has its own place at the row's edge on every layout. Laid over the trailing marks
  // it hid the last one whenever the pointer was on the row, so that mark could be neither read
  // nor pressed.
  const keepsPlace = touch ? visible : visible || reserved;
  return (
    <>
      {keepsPlace ? (
        <View
          pointerEvents="none"
          style={touch ? [styles.touchMenuSpace, actionSize] : styles.menuSpace}
          testID="sidebar-menu-space"
        />
      ) : null}
      {visible ? (
        <View
          testID="sidebar-menu-backdrop"
          style={[
            styles.menuEdge,
            styles.menuBackdrop(backdrop),
            !touch && !pinned && styles.menuReveal,
            actionSize,
          ]}
        >
          {children}
        </View>
      ) : null}
    </>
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
  menuBackdrop: (backdrop: SidebarSurfaceBackdrop) => ({
    backgroundColor: theme.colors[backdrop],
  }),
  // Stays mounted so CSS can reveal it on row hover and hide it again when the list moves.
  menuReveal: revealOnGroupHover(SIDEBAR_WORKSPACE_HOVER_GROUP),
  touchMenuSpace: { flexShrink: 0, marginLeft: 4 },
  // The kebab's place on hover layouts: its width only, so the title line keeps its height.
  menuSpace: { flexShrink: 0, width: LIST_ROW_ACTION_SIZE },
  menuEdge: {
    position: "absolute",
    right: 0,
    alignItems: "flex-end",
    justifyContent: "center",
    borderRadius: 0,
  },
}));
