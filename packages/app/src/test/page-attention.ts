import { act } from "react";

/**
 * Gives the page attention, as a person moving the pointer would, so a test that expects moving
 * status rings or hourglasses does not depend on how long the run has gone without input.
 */
export function attendPage(): void {
  act(() => {
    window.dispatchEvent(new PointerEvent("pointermove"));
  });
}
