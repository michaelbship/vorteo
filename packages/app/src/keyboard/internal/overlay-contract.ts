import type { RefObject } from "react";
import type { KeyboardInputEvent } from "./overlays";
export interface OverlayRegistration {
  active: boolean;
  layer: number;
  keys: readonly string[];
  onKeyDown(event: KeyboardInputEvent): boolean;
  /** Omit to capture the opener. Pass null when the caller restores focus after dismissal. */
  restoreFocusRef?: RefObject<unknown> | null;
  manageFocus?: boolean;
  focusBehavior?: "trap" | "none";
}
