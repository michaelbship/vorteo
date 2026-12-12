import { describe, expect, it } from "vitest";
import { resolveBottomOverlayTailInset, shouldReserveColumnFade } from "./bottom-overlay-inset";

describe("shouldReserveColumnFade", () => {
  it("reserves fade clearance only for native split columns without an inline card host", () => {
    expect(shouldReserveColumnFade({ split: true, isNative: true, inlineCardsHost: false })).toBe(
      true,
    );
    expect(shouldReserveColumnFade({ split: true, isNative: false, inlineCardsHost: false })).toBe(
      false,
    );
    expect(shouldReserveColumnFade({ split: true, isNative: true, inlineCardsHost: true })).toBe(
      false,
    );
    expect(shouldReserveColumnFade({ split: false, isNative: true, inlineCardsHost: false })).toBe(
      false,
    );
  });
});

describe("resolveBottomOverlayTailInset", () => {
  it("adds only the space missing after existing footer clearance", () => {
    expect(
      resolveBottomOverlayTailInset({
        requiredTailClearance: 56,
        existingTailSpacing: 24,
      }),
    ).toBe(32);
  });

  it("reserves the full overlay and clearance when the tail has no spacing", () => {
    expect(
      resolveBottomOverlayTailInset({
        requiredTailClearance: 56,
        existingTailSpacing: 0,
      }),
    ).toBe(56);
  });
});
