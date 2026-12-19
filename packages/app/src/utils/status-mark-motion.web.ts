/**
 * How long a status mark holds each position. Rings and hourglasses move in steps of this length
 * instead of on every display refresh, so the browser draws about 13 frames a second for them
 * rather than 60 or 120. Every mark runs on the document timeline from time 0, so all their steps
 * fall in the same frames: 75 ms divides both the ring's 2.7 s turn and the hourglass's 9 s
 * loop. At this step a ring turns 10° at a time, under a pixel of arc. Finer steps cost more:
 * measured in software-rendered Chromium, 60 ms lost over half the saving and 33 ms all of it.
 *
 * Marks scrolled out of view keep stepping on purpose: an IntersectionObserver on them made
 * Chromium run main-thread frames for every display refresh, which cost more than it saved.
 */
export const STATUS_MARK_STEP_MS = 75;

/** The timing function that moves a looping mark of `durationMs` in status-mark steps. */
export function statusMarkEasing(durationMs: number): string {
  return `steps(${Math.max(1, Math.round(durationMs / STATUS_MARK_STEP_MS))})`;
}
