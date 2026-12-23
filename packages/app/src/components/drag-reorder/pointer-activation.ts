export type DragPickup = "atOnce" | "pressAndHold";

export const PRESS_AND_HOLD_PICKUP = {
  delayMs: 350,
  mouseTolerance: 6,
  touchTolerance: 8,
} as const;

export type PointerActivationConstraint =
  | { distance: number }
  | { delay: number; tolerance: number };

export interface DragActivationConfig {
  movementDistance: number;
  touchHoldDelayMs: number;
  touchHoldTolerance: number;
  pickup?: DragPickup;
}

export interface DragActivationConstraints {
  mouse: PointerActivationConstraint;
  touch: PointerActivationConstraint;
}

export function getDragActivationConstraints(
  useDragHandle: boolean,
  config: DragActivationConfig,
): DragActivationConstraints {
  if (config.pickup === "pressAndHold") {
    const { delayMs, mouseTolerance, touchTolerance } = PRESS_AND_HOLD_PICKUP;
    return {
      mouse: { delay: delayMs, tolerance: mouseTolerance },
      touch: { delay: delayMs, tolerance: touchTolerance },
    };
  }

  const movement = { distance: config.movementDistance };
  const touch = useDragHandle
    ? { delay: config.touchHoldDelayMs, tolerance: config.touchHoldTolerance }
    : movement;

  return { mouse: movement, touch };
}

export function getNativeDragPickup(pickup: DragPickup) {
  if (pickup === "pressAndHold") {
    return {
      armDelayMs: PRESS_AND_HOLD_PICKUP.delayMs,
      armTolerance: PRESS_AND_HOLD_PICKUP.touchTolerance,
      menuDelayMs: null,
    };
  }
  return { armDelayMs: 180, armTolerance: 4, menuDelayMs: 450 };
}
