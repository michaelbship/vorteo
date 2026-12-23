import { describe, expect, it } from "vitest";
import {
  adjustRange,
  copyRange,
  nearestCursor,
  orderedRange,
  rangeGeometry,
  visibleBody,
  wordAt,
} from "@/assistant-selection-copy/native-range";
import { shouldAnimateNativeScrollToBottom } from "./native-scroll-animation";

it("copies backwards past a recycled row without splitting a phone emoji", () => {
  const rows = [
    {
      key: "older",
      text: "A 📱",
      lines: [{ start: 0, top: 0, height: 18, xs: [0, 8, 14, 14, 31] }],
    },
    { key: "middle", text: "Between", lines: [] },
    {
      key: "newer",
      text: "Last word",
      lines: [{ start: 0, top: 90, height: 18, xs: [0, 8, 16, 24, 32] }],
    },
  ];
  const anchor = wordAt(nearestCursor(rows, { x: 11, y: 96 })!, rows[2]!.text)!;
  const focus = nearestCursor(rows, { x: 14, y: 8 })!;
  const range = orderedRange(
    rows.map((row) => row.key),
    anchor.end,
    focus,
  );
  expect(copyRange(rows, range)).toBe("📱\n\nBetween\n\nLast");
  const adjusted = adjustRange(rows, range, "start", 1);
  expect(copyRange(rows, adjusted)).toBe("Between\n\nLast");
  expect(rangeGeometry(rows, adjusted).handles.start).toBeDefined();
  const boundary = { ...range, end: { key: "newer", offset: 0 } };
  expect(rangeGeometry(rows, boundary).handles.end).toBeDefined();
  const clipped = { ...rows[2]!, lines: [{ ...rows[2]!.lines[0]!, clipLeft: 8, clipRight: 24 }] };
  expect(nearestCursor([clipped], { x: 0, y: 96 })?.offset).toBe(1);
  expect(nearestCursor([clipped], { x: 99, y: 96 })?.offset).toBe(3);
});

it("retains a selected prompt line leaving the screen without revealing the rest of the prompt", () => {
  const first = { start: 0, top: 0, height: 18, xs: [0, 8, 16] };
  const second = { ...first, start: 3, top: 18 };
  const hidden = { ...first, start: 6, top: 36, height: 2, naturalBottom: 54 };
  const prompt = { y: 0, text: "Hi\nUI\nNo", lines: [first, second, hidden] };
  const previous = visibleBody("prompt", prompt, 38)!;
  const partial = { ...prompt, lines: [first] };
  expect(visibleBody("prompt", partial, 38, previous)?.text).toBe("Hi\nUI");
  expect(visibleBody("prompt", partial, 18, previous)?.text).toBe("Hi");
});

describe("native scroll-to-bottom animation", () => {
  it("jumps across unmounted history instead of animating through blank rows", () => {
    expect(
      shouldAnimateNativeScrollToBottom({ offsetY: 60_000, viewportHeight: 600, windowSize: 10 }),
    ).toBe(false);
  });

  it("keeps near-bottom movement eligible for animation", () => {
    expect(
      shouldAnimateNativeScrollToBottom({ offsetY: 300, viewportHeight: 600, windowSize: 10 }),
    ).toBe(true);
  });

  it("bounds travel by the bottom-side overscan, not the whole window", () => {
    expect(
      shouldAnimateNativeScrollToBottom({ offsetY: 2700, viewportHeight: 600, windowSize: 10 }),
    ).toBe(true);
    expect(
      shouldAnimateNativeScrollToBottom({ offsetY: 2701, viewportHeight: 600, windowSize: 10 }),
    ).toBe(false);
    expect(
      shouldAnimateNativeScrollToBottom({ offsetY: 1500, viewportHeight: 600, windowSize: 5 }),
    ).toBe(false);
  });

  it("does not animate before the viewport has been measured", () => {
    expect(
      shouldAnimateNativeScrollToBottom({ offsetY: 0, viewportHeight: 0, windowSize: 10 }),
    ).toBe(false);
  });
});
