export const DAMPED_AUTO_SCROLL_EDGE_BAND_PX = 32;
export const DAMPED_AUTO_SCROLL_DWELL_MS = 180;
export const DAMPED_AUTO_SCROLL_MIN_SPEED_PX_S = 90;
export const DAMPED_AUTO_SCROLL_MAX_SPEED_PX_S = 240;
export const DAMPED_AUTO_SCROLL_BRAKE_RETREAT_PX = 4;

export type AutoScrollDirection = "up" | "down" | "none";

export interface DampedAutoScrollState {
  direction: AutoScrollDirection;
  dwellStartMs: number | null;
  peakPenetrationPx: number;
  braked: boolean;
}

export interface DampedAutoScrollInput {
  pointerY: number;
  containerTop: number;
  containerBottom: number;
  nowMs: number;
  dtMs: number;
}

export interface DampedAutoScrollStep {
  state: DampedAutoScrollState;
  speedPxPerSec: number;
  deltaPx: number;
}

export function createDampedAutoScrollState(): DampedAutoScrollState {
  return {
    direction: "none",
    dwellStartMs: null,
    peakPenetrationPx: 0,
    braked: false,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolveBand(
  pointerY: number,
  containerTop: number,
  containerBottom: number,
): { direction: AutoScrollDirection; penetrationPx: number } {
  const height = containerBottom - containerTop;
  if (height <= 0) return { direction: "none", penetrationPx: 0 };
  const band = Math.min(DAMPED_AUTO_SCROLL_EDGE_BAND_PX, height / 2);
  const topBoundary = containerTop + band;
  const bottomBoundary = containerBottom - band;

  if (pointerY <= topBoundary) {
    return {
      direction: "up",
      penetrationPx: clamp(topBoundary - pointerY, 0, DAMPED_AUTO_SCROLL_EDGE_BAND_PX),
    };
  }
  if (pointerY >= bottomBoundary) {
    return {
      direction: "down",
      penetrationPx: clamp(pointerY - bottomBoundary, 0, DAMPED_AUTO_SCROLL_EDGE_BAND_PX),
    };
  }
  return { direction: "none", penetrationPx: 0 };
}

/**
 * Pure frame step for careful, damped sidebar drag auto-scrolling:
 * - Outer 32px top/bottom edge bands only; center stays 0 px/s.
 * - 180ms dwell delay inside an edge band before scroll starts.
 * - Quadratic ramp from 90 px/s capped strictly at 240 px/s at the outer edge.
 * - Instant zero-inertia brake when retreating >= 4px back toward center.
 */
export function stepDampedAutoScroll(
  previous: DampedAutoScrollState,
  input: DampedAutoScrollInput,
): DampedAutoScrollStep {
  const { direction, penetrationPx } = resolveBand(
    input.pointerY,
    input.containerTop,
    input.containerBottom,
  );

  if (direction === "none") {
    return {
      state: createDampedAutoScrollState(),
      speedPxPerSec: 0,
      deltaPx: 0,
    };
  }

  // Switched edge band or freshly entered: begin dwell timer cleanly.
  if (previous.direction !== direction) {
    return {
      state: {
        direction,
        dwellStartMs: input.nowMs,
        peakPenetrationPx: penetrationPx,
        braked: false,
      },
      speedPxPerSec: 0,
      deltaPx: 0,
    };
  }

  // Moving 4px back toward center stops scroll on the very next frame with zero inertia.
  if (previous.peakPenetrationPx - penetrationPx >= DAMPED_AUTO_SCROLL_BRAKE_RETREAT_PX) {
    return {
      state: {
        direction,
        dwellStartMs: null,
        peakPenetrationPx: penetrationPx,
        braked: true,
      },
      speedPxPerSec: 0,
      deltaPx: 0,
    };
  }

  // After braking inside the edge band, stay stopped until pointer pushes deeper again.
  if (previous.braked) {
    if (penetrationPx > previous.peakPenetrationPx) {
      return {
        state: {
          direction,
          dwellStartMs: input.nowMs,
          peakPenetrationPx: penetrationPx,
          braked: false,
        },
        speedPxPerSec: 0,
        deltaPx: 0,
      };
    }
    return {
      state: {
        ...previous,
        peakPenetrationPx: Math.min(previous.peakPenetrationPx, penetrationPx),
      },
      speedPxPerSec: 0,
      deltaPx: 0,
    };
  }

  const dwellStartMs = previous.dwellStartMs ?? input.nowMs;
  const peakPenetrationPx = Math.max(previous.peakPenetrationPx, penetrationPx);
  const nextState: DampedAutoScrollState = {
    direction,
    dwellStartMs,
    peakPenetrationPx,
    braked: false,
  };

  if (input.nowMs - dwellStartMs < DAMPED_AUTO_SCROLL_DWELL_MS) {
    return { state: nextState, speedPxPerSec: 0, deltaPx: 0 };
  }

  const ratio = clamp(penetrationPx / DAMPED_AUTO_SCROLL_EDGE_BAND_PX, 0, 1);
  const speedPxPerSec =
    DAMPED_AUTO_SCROLL_MIN_SPEED_PX_S +
    (DAMPED_AUTO_SCROLL_MAX_SPEED_PX_S - DAMPED_AUTO_SCROLL_MIN_SPEED_PX_S) * ratio * ratio;
  const dtSeconds = Math.max(0, input.dtMs) / 1000;
  const sign = direction === "down" ? 1 : -1;

  return {
    state: nextState,
    speedPxPerSec,
    deltaPx: sign * speedPxPerSec * dtSeconds,
  };
}

/** Walks up from `element` to find the nearest vertically scrollable sidebar container. */
export function findVerticalScrollContainer(element: Element | null): HTMLElement | null {
  let current = element?.parentElement ?? null;
  while (current) {
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if (
      (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
      current.scrollHeight > current.clientHeight
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

/**
 * Starts a damped requestAnimationFrame auto-scroll loop for an active drag session.
 * Returns a cleanup callback that cancels immediately on drop, cancel, or unmount.
 */
export function startDampedAutoScroll(input: {
  getScrollContainer: () => HTMLElement | null;
  getPointerY: () => number | null;
  onScrolled?: () => void;
}): () => void {
  let stopped = false;
  let frameId: number | null = null;
  let state = createDampedAutoScrollState();
  let lastFrameMs: number | null = null;

  const tick = (nowMs: number) => {
    if (stopped) return;
    const dtMs = lastFrameMs === null ? 16 : Math.min(50, Math.max(0, nowMs - lastFrameMs));
    lastFrameMs = nowMs;

    const container = input.getScrollContainer();
    const pointerY = input.getPointerY();
    if (container && pointerY !== null) {
      const rect = container.getBoundingClientRect();
      const result = stepDampedAutoScroll(state, {
        pointerY,
        containerTop: rect.top,
        containerBottom: rect.bottom,
        nowMs,
        dtMs,
      });
      state = result.state;
      if (result.deltaPx !== 0) {
        const prevTop = container.scrollTop;
        container.scrollTop += result.deltaPx;
        if (container.scrollTop !== prevTop) {
          input.onScrolled?.();
        }
      }
    } else {
      state = createDampedAutoScrollState();
    }

    frameId = requestAnimationFrame(tick);
  };

  frameId = requestAnimationFrame(tick);
  return () => {
    stopped = true;
    if (frameId !== null) cancelAnimationFrame(frameId);
  };
}
