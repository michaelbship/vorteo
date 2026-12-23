import { hoverStyle } from "./hover";
import type { Theme } from "./theme";

/** The built-in appearances match their quiet panels; plugin themes keep a raised control. */
function floatingControlFill(theme: Theme) {
  return theme.appearance ? theme.colors.surfacePanel : theme.colors.surface2;
}

/** Floating navigation controls share the same surface, outline and soft elevation. */
export function floatingControlSurface(theme: Theme) {
  return {
    borderWidth: 1,
    borderColor: theme.colors.controlBorder,
    borderRadius: theme.borderRadius.full,
    backgroundColor: floatingControlFill(theme),
    ...theme.shadow.sm,
  };
}

/**
 * Hover for a floating control drawn with a button variant. Button hovers use `surface4`, which
 * appearance and plugin themes make translucent, so content scrolling under the control would
 * show through. This keeps the control's resting background and paints the tint over it as a
 * layer, so hover is never more translucent than rest.
 */
export function floatingControlHover(theme: Theme) {
  const tint = theme.colors.surface4;
  return hoverStyle({
    backgroundColor: floatingControlFill(theme),
    backgroundImage: `linear-gradient(${tint}, ${tint})`,
    borderColor: theme.colors.controlBorder,
  });
}
