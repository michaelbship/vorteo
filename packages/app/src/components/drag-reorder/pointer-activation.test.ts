import { describe, expect, it } from "vitest";
import { getDragActivationConstraints, getNativeDragPickup } from "./pointer-activation";
import { decideLongPressMove } from "@/utils/sidebar-gesture-arbitration";

const config = { movementDistance: 6, touchHoldDelayMs: 180, touchHoldTolerance: 8 };

describe("sidebar drag pickup", () => {
  it.each([
    { pickup: "atOnce", pointer: "mouse", expected: { distance: 6 } },
    { pickup: "atOnce", pointer: "touch", expected: { delay: 180, tolerance: 8 } },
    { pickup: "pressAndHold", pointer: "mouse", expected: { delay: 350, tolerance: 6 } },
    { pickup: "pressAndHold", pointer: "touch", expected: { delay: 350, tolerance: 8 } },
  ] as const)("$pickup pickup with $pointer", ({ pickup, pointer, expected }) => {
    expect(getDragActivationConstraints(true, { ...config, pickup })[pointer]).toEqual(expected);
  });

  it("keeps movement activation on standard dedicated handles", () => {
    expect(getDragActivationConstraints(false, config).touch).toEqual({ distance: 6 });
  });

  it("arms native pickup after the same hold and lets a moving finger scroll", () => {
    const { armDelayMs, armTolerance } = getNativeDragPickup("pressAndHold");
    expect(armDelayMs).toBe(350);
    expect(
      decideLongPressMove({
        dragArmed: false,
        didStartDrag: false,
        startPoint: { x: 0, y: 0 },
        currentPoint: { x: 0, y: 9 },
        cancelSlopPx: armTolerance,
        scrollSlopPx: armTolerance,
      }),
    ).toBe("vertical_scroll");
  });

  it.each([
    { pickup: "atOnce", expected: 450 },
    { pickup: "pressAndHold", expected: null },
  ] as const)("$pickup pickup context menu timer", ({ pickup, expected }) => {
    expect(getNativeDragPickup(pickup).menuDelayMs).toBe(expected);
  });
});
