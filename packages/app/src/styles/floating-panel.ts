import { StyleSheet } from "react-native-unistyles";
import { CARD_NO_SHADOW } from "./depth";

export const FLOATING_PANEL_INSET = 8;
export const FLOATING_PANEL_CONTROL_HEIGHT = 44;

// Docked frame sizes (a theme with `chrome: "docked"`): panels sit flush, so the inset shrinks to
// the content's own breathing room.
/** Spacing inside docked panels, in place of the floating gap. */
export const DOCKED_PANEL_INSET = 4;
/** Space around and between the docked sidebar's two boxes. */
export const DOCKED_SIDEBAR_GAP = 7;
/** Horizontal padding inside the docked sidebar's lower box, around the list and footer. */
export const DOCKED_SIDEBAR_BOX_PADDING = 4;
/**
 * Everything between the docked sidebar's outer edge and its list rows, across both sides: the
 * column's padding, its 1px right edge, the lower box's two borders and its padding.
 */
export const DOCKED_SIDEBAR_LIST_INSETS =
  DOCKED_SIDEBAR_GAP * 2 + 1 + 2 + DOCKED_SIDEBAR_BOX_PADDING * 2;
/** Padding around the docked card column's cards. */
export const DOCKED_CARD_COLUMN_PADDING = 8;
/** Height of a docked card's header row. */
export const DOCKED_CARD_HEADER_HEIGHT = 36;
/** Height of a docked card's heading actions. */
export const DOCKED_CARD_ACTION_SIZE = 28;

/** Shared chrome for both navigation and the complete supporting-card group. */
export const floatingPanelStyles = StyleSheet.create((theme) => ({
  surface: {
    borderWidth: 1,
    borderColor: theme.colors.floatingPanelBorder,
    borderRadius: theme.shape.panelRadius,
    backgroundColor: theme.colors.surfaceSidebar,
    ...(theme.appearance ? CARD_NO_SHADOW : theme.shadow.md),
  },
}));
