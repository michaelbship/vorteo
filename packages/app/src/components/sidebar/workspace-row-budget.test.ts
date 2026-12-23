import { describe, expect, it } from "vitest";
import {
  resolveWorkspaceRowBudget,
  sidebarListWidth,
  sidebarWidthDuringResize,
  workspaceRowRestingMenuWidth,
} from "./workspace-row-budget";

const allMarks = { pin: true, protection: true, host: true, factoryReview: true };

describe("workspace row space", () => {
  it.each([
    { width: 161, depth: 1, shown: [], level: 1, overlay: true },
    { width: 161, depth: 6, shown: [], level: 1, overlay: true },
    { width: 175, depth: 1, shown: [], level: 1, overlay: true },
    { width: 175, depth: 6, shown: [], level: 2, overlay: true },
    { width: 200, depth: 2, shown: [], level: 2, overlay: false },
    { width: 279, depth: 4, shown: ["factoryReview", "host"], level: 4, overlay: false },
    {
      width: 279,
      depth: 30,
      scheduled: false,
      info: { pin: false, protection: false, host: true, factoryReview: false },
      shown: ["host"],
      level: 9,
      overlay: false,
    },
    { width: 161, depth: 6, fontSize: 20, shown: [], level: 0, overlay: true },
    { width: 161, depth: 6, fontSize: 21, shown: [], level: 0, overlay: true },
    { width: 256, depth: 11, touch: true, shown: [], level: 7, overlay: false },
  ])("keeps the controls reachable at $width and depth $depth", (entry) => {
    const fontSize = entry.fontSize ?? 14;
    const result = resolveWorkspaceRowBudget({
      width: entry.width,
      depth: entry.depth,
      fontSize,
      mode: entry.touch ? "touch-web" : "pointer",
      scheduled: entry.scheduled ?? true,
      info: entry.info ?? allMarks,
    });
    const shown = Object.entries(result.info)
      .filter(([, visible]) => visible)
      .map(([mark]) => mark);
    expect(shown.sort()).toEqual([...entry.shown].sort());
    expect(result.depth).toBe(entry.level);
    expect(result.overlayMenu).toBe(entry.overlay);
    expect(result.titleWidth).toBe(Math.ceil(fontSize * 4.25));
  });

  // A docked sidebar's boxes take more room than the floating panel's insets, so its rows must
  // budget against the narrower list: at the width where a floating row first shows the inline
  // menu, a docked row still uses the overlay, and it reveals the menu only with the same room.
  it("budgets docked rows against the list inside the boxes, not the outer width", () => {
    const row = (width: number) =>
      resolveWorkspaceRowBudget({
        width,
        fontSize: 14,
        depth: 1,
        mode: "pointer",
        scheduled: true,
        info: allMarks,
      });
    const resting = workspaceRowRestingMenuWidth(14);
    expect(row(sidebarListWidth(resting, false)).overlayMenu).toBe(false);
    expect(row(sidebarListWidth(resting, true)).overlayMenu).toBe(true);
    expect(row(sidebarListWidth(180, true)).overlayMenu).toBe(true);
    let outer = resting;
    while (row(sidebarListWidth(outer, true)).overlayMenu) outer += 1;
    expect(sidebarListWidth(outer, true)).toBe(resting);
  });

  it("steps drag measurements without moving the expanded, menu, or optional-mark thresholds", () => {
    const defaultWidth = (width: number) => sidebarWidthDuringResize(width, 14, "pointer");
    expect(defaultWidth(161)).toBe(defaultWidth(163));
    expect(defaultWidth(160)).toBeLessThan(defaultWidth(161));
    expect(defaultWidth(279)).toBeLessThan(defaultWidth(280));
    expect(defaultWidth(280)).toBe(defaultWidth(281));
    for (const fontSize of [14, 21]) {
      const boundary = workspaceRowRestingMenuWidth(fontSize);
      expect(sidebarWidthDuringResize(boundary - 1, fontSize, "pointer")).toBeLessThan(boundary);
      expect(sidebarWidthDuringResize(boundary, fontSize, "pointer")).toBe(boundary);
    }
  });
});
