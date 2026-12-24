import { describe, expect, it } from "vitest";
import {
  createDampedAutoScrollState,
  DAMPED_AUTO_SCROLL_DWELL_MS,
  DAMPED_AUTO_SCROLL_EDGE_BAND_PX,
  DAMPED_AUTO_SCROLL_MAX_SPEED_PX_S,
  DAMPED_AUTO_SCROLL_MIN_SPEED_PX_S,
  stepDampedAutoScroll,
} from "./damped-auto-scroll";

const BOUNDS = { containerTop: 100, containerBottom: 500 };

describe("stepDampedAutoScroll", () => {
  it("stays strictly 0 px/s throughout the center region outside the 32px edge bands", () => {
    let state = createDampedAutoScrollState();
    for (const pointerY of [133, 250, 300, 467]) {
      const step = stepDampedAutoScroll(state, {
        ...BOUNDS,
        pointerY,
        nowMs: 1000,
        dtMs: 16,
      });
      state = step.state;
      expect(step.speedPxPerSec).toBe(0);
      expect(step.deltaPx).toBe(0);
    }
  });

  it("enforces the 180ms dwell delay before scrolling begins inside the 32px edge band", () => {
    let state = createDampedAutoScrollState();
    // Enter bottom 32px band (468..500) at t=0.
    const enter = stepDampedAutoScroll(state, {
      ...BOUNDS,
      pointerY: 484,
      nowMs: 0,
      dtMs: 16,
    });
    state = enter.state;
    expect(enter.deltaPx).toBe(0);

    // Still under 180ms at t=179 -> strictly 0.
    const beforeDwell = stepDampedAutoScroll(state, {
      ...BOUNDS,
      pointerY: 484,
      nowMs: DAMPED_AUTO_SCROLL_DWELL_MS - 1,
      dtMs: 16,
    });
    state = beforeDwell.state;
    expect(beforeDwell.deltaPx).toBe(0);

    // At exactly 180ms -> begins smooth quadratic ramp.
    const afterDwell = stepDampedAutoScroll(state, {
      ...BOUNDS,
      pointerY: 484,
      nowMs: DAMPED_AUTO_SCROLL_DWELL_MS,
      dtMs: 1000,
    });
    // Mid-band penetration = 16 / 32 = 0.5 -> 90 + 150 * 0.25 = 127.5 px/s.
    expect(afterDwell.speedPxPerSec).toBeCloseTo(127.5, 5);
    expect(afterDwell.deltaPx).toBeCloseTo(127.5, 5);
  });

  it("ramps quadratically from 90 px/s at the inner lip and caps strictly at 240 px/s at the outer edge", () => {
    let state = createDampedAutoScrollState();
    state = stepDampedAutoScroll(state, {
      ...BOUNDS,
      pointerY: BOUNDS.containerBottom - DAMPED_AUTO_SCROLL_EDGE_BAND_PX,
      nowMs: 0,
      dtMs: 16,
    }).state;

    const atLip = stepDampedAutoScroll(state, {
      ...BOUNDS,
      pointerY: BOUNDS.containerBottom - DAMPED_AUTO_SCROLL_EDGE_BAND_PX,
      nowMs: 200,
      dtMs: 1000,
    });
    expect(atLip.speedPxPerSec).toBe(DAMPED_AUTO_SCROLL_MIN_SPEED_PX_S);

    const atOuterEdge = stepDampedAutoScroll(atLip.state, {
      ...BOUNDS,
      pointerY: BOUNDS.containerBottom,
      nowMs: 250,
      dtMs: 1000,
    });
    expect(atOuterEdge.speedPxPerSec).toBe(DAMPED_AUTO_SCROLL_MAX_SPEED_PX_S);

    // Pushing past the container edge still caps strictly at 240 px/s.
    const beyondEdge = stepDampedAutoScroll(atOuterEdge.state, {
      ...BOUNDS,
      pointerY: BOUNDS.containerBottom + 40,
      nowMs: 300,
      dtMs: 1000,
    });
    expect(beyondEdge.speedPxPerSec).toBe(DAMPED_AUTO_SCROLL_MAX_SPEED_PX_S);

    // Top band scrolls upward (negative deltaPx) capped at -240 px/s.
    let topState = createDampedAutoScrollState();
    topState = stepDampedAutoScroll(topState, {
      ...BOUNDS,
      pointerY: BOUNDS.containerTop,
      nowMs: 400,
      dtMs: 16,
    }).state;
    const topScroll = stepDampedAutoScroll(topState, {
      ...BOUNDS,
      pointerY: BOUNDS.containerTop,
      nowMs: 600,
      dtMs: 1000,
    });
    expect(topScroll.deltaPx).toBe(-DAMPED_AUTO_SCROLL_MAX_SPEED_PX_S);
  });

  it("brakes with zero inertia on the next frame when pointer retreats 4px toward center", () => {
    let state = createDampedAutoScrollState();
    state = stepDampedAutoScroll(state, {
      ...BOUNDS,
      pointerY: 496,
      nowMs: 0,
      dtMs: 16,
    }).state;

    // Actively scrolling at t=220 (penetration = 28px).
    const scrolling = stepDampedAutoScroll(state, {
      ...BOUNDS,
      pointerY: 496,
      nowMs: 220,
      dtMs: 16,
    });
    expect(scrolling.deltaPx).toBeGreaterThan(0);

    // Retreat 4px back toward center (496 -> 492): instant zero-inertia brake!
    const braked = stepDampedAutoScroll(scrolling.state, {
      ...BOUNDS,
      pointerY: 492,
      nowMs: 236,
      dtMs: 16,
    });
    expect(braked.speedPxPerSec).toBe(0);
    expect(braked.deltaPx).toBe(0);
    expect(braked.state.braked).toBe(true);

    // Holding steady after braking stays stopped with zero coasting.
    const stillBraked = stepDampedAutoScroll(braked.state, {
      ...BOUNDS,
      pointerY: 492,
      nowMs: 500,
      dtMs: 16,
    });
    expect(stillBraked.deltaPx).toBe(0);
  });
});
