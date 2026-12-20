import { describe, expect, it } from "vitest";
import {
  CHROME_HYSTERESIS_FACTOR,
  DEFAULT_COMPARE_MIN_STAGE_WIDTH,
  DEFAULT_COMPARE_ROW_MIN_WIDTH,
  computeContainFittedArea,
  extractImageLoadDimensions,
  resolveAdaptiveMediaChromeLayout,
  resolvePreviewZoomLayout,
} from "./adaptive-media-layout";

describe("computeContainFittedArea", () => {
  it("computes exact contain-fitted pixel area for width-limited and height-limited ratios", () => {
    expect(computeContainFittedArea(1000, 800, 16 / 9)).toBeCloseTo(562_500, 1);
    expect(computeContainFittedArea(1000, 800, 9 / 16)).toBeCloseTo(360_000, 1);
    expect(computeContainFittedArea(1000, 800, 1)).toBeCloseTo(640_000, 1);
  });

  it("returns 0 for non-positive or non-finite inputs", () => {
    expect(computeContainFittedArea(0, 800, 1)).toBe(0);
    expect(computeContainFittedArea(1000, -10, 1)).toBe(0);
    expect(computeContainFittedArea(1000, 800, 0)).toBe(0);
    expect(computeContainFittedArea(1000, 800, Number.NaN)).toBe(0);
  });
});

describe("extractImageLoadDimensions", () => {
  it("reads nativeEvent.source from React Native Image onLoad", () => {
    expect(
      extractImageLoadDimensions({
        nativeEvent: { source: { width: 1080, height: 1920 } },
      }),
    ).toEqual({ width: 1080, height: 1920 });
  });

  it("reads nativeEvent.target naturalWidth/naturalHeight from react-native-web Image onLoad", () => {
    expect(
      extractImageLoadDimensions({
        nativeEvent: { target: { naturalWidth: 1920, naturalHeight: 1080 } },
      }),
    ).toEqual({ width: 1920, height: 1080 });
  });

  it("returns null for missing or non-positive dimensions", () => {
    expect(extractImageLoadDimensions(null)).toBeNull();
    expect(extractImageLoadDimensions({ nativeEvent: {} })).toBeNull();
    expect(
      extractImageLoadDimensions({ nativeEvent: { source: { width: 0, height: 100 } } }),
    ).toBeNull();
  });
});

describe("resolveAdaptiveMediaChromeLayout", () => {
  const DESKTOP = { compact: false, containerWidth: 1400, containerHeight: 820 };

  it("places chrome on the side for portrait 9:16 and 3:4 images on desktop", () => {
    const portrait916 = resolveAdaptiveMediaChromeLayout({
      ...DESKTOP,
      mediaWidth: 1080,
      mediaHeight: 1920,
    });
    expect(portrait916.placement).toBe("side");
    expect(portrait916.sideArea).toBeGreaterThan(portrait916.bottomArea * CHROME_HYSTERESIS_FACTOR);

    const portrait34 = resolveAdaptiveMediaChromeLayout({
      ...DESKTOP,
      mediaWidth: 900,
      mediaHeight: 1200,
    });
    expect(portrait34.placement).toBe("side");
    expect(portrait34.sideArea).toBeGreaterThan(portrait34.bottomArea);
  });

  it("places chrome on the side for square 1:1 images on widescreen desktop", () => {
    const square = resolveAdaptiveMediaChromeLayout({
      ...DESKTOP,
      mediaWidth: 1024,
      mediaHeight: 1024,
    });
    expect(square.placement).toBe("side");
    expect(square.sideArea).toBeGreaterThan(square.bottomArea);
  });

  it("places chrome at the bottom for wide 16:9 and ultrawide 21:9 images on desktop", () => {
    const wide169 = resolveAdaptiveMediaChromeLayout({
      ...DESKTOP,
      mediaWidth: 1920,
      mediaHeight: 1080,
    });
    expect(wide169.placement).toBe("bottom");
    expect(wide169.bottomArea).toBeGreaterThan(wide169.sideArea);

    const ultrawide219 = resolveAdaptiveMediaChromeLayout({
      ...DESKTOP,
      mediaWidth: 2560,
      mediaHeight: 1080,
    });
    expect(ultrawide219.placement).toBe("bottom");
    expect(ultrawide219.bottomArea).toBeGreaterThan(ultrawide219.sideArea);
  });

  it("always uses bottom on compact mobile or narrow desktop windows", () => {
    const mobile = resolveAdaptiveMediaChromeLayout({
      compact: true,
      containerWidth: 1400,
      containerHeight: 820,
      mediaWidth: 900,
      mediaHeight: 1600,
    });
    expect(mobile.placement).toBe("bottom");

    const narrowDesktop = resolveAdaptiveMediaChromeLayout({
      compact: false,
      containerWidth: 700,
      containerHeight: 820,
      mediaWidth: 900,
      mediaHeight: 1600,
    });
    expect(narrowDesktop.placement).toBe("bottom");
  });

  it("picks side when a very short wide container leaves no room for a bottom bar", () => {
    const shortWide = resolveAdaptiveMediaChromeLayout({
      compact: false,
      containerWidth: 1200,
      containerHeight: 120,
      bottomBarHeight: 128,
      mediaWidth: 1920,
      mediaHeight: 1080,
    });
    expect(shortWide.bottomArea).toBe(0);
    expect(shortWide.sideArea).toBeGreaterThan(0);
    expect(shortWide.placement).toBe("side");
  });

  it("applies 4% hysteresis around the break-even aspect ratio to prevent resize flicker", () => {
    const breakEvenRatio = 1080 / 692;
    const slightSideAdvantageRatio = breakEvenRatio / 1.015;

    const withoutPrevious = resolveAdaptiveMediaChromeLayout({
      ...DESKTOP,
      mediaWidth: Math.round(slightSideAdvantageRatio * 1000),
      mediaHeight: 1000,
    });
    expect(withoutPrevious.sideArea).toBeGreaterThan(withoutPrevious.bottomArea);
    expect(withoutPrevious.sideArea).toBeLessThan(
      withoutPrevious.bottomArea * CHROME_HYSTERESIS_FACTOR,
    );
    expect(withoutPrevious.placement).toBe("bottom");

    const holdingSide = resolveAdaptiveMediaChromeLayout({
      ...DESKTOP,
      mediaWidth: Math.round(breakEvenRatio * 1.015 * 1000),
      mediaHeight: 1000,
      previousPlacement: "side",
    });
    expect(holdingSide.placement).toBe("side");

    const clearSide = resolveAdaptiveMediaChromeLayout({
      ...DESKTOP,
      mediaWidth: Math.round((breakEvenRatio / 1.05) * 1000),
      mediaHeight: 1000,
    });
    expect(clearSide.placement).toBe("side");
  });

  it("falls back to container aspect ratio with hysteresis when media dimensions are unknown", () => {
    expect(
      resolveAdaptiveMediaChromeLayout({
        ...DESKTOP,
        mediaWidth: null,
        mediaHeight: null,
      }).placement,
    ).toBe("side");

    expect(
      resolveAdaptiveMediaChromeLayout({
        compact: false,
        containerWidth: 1000,
        containerHeight: 820,
        mediaWidth: null,
        mediaHeight: null,
      }).placement,
    ).toBe("bottom");

    // 1160 / 820 = 1.4146 sits in [1.45 / 1.04 = 1.394, 1.45): holds "side" when already side.
    expect(
      resolveAdaptiveMediaChromeLayout({
        compact: false,
        containerWidth: 1160,
        containerHeight: 820,
        mediaWidth: null,
        mediaHeight: null,
        previousPlacement: "side",
      }).placement,
    ).toBe("side");

    expect(
      resolveAdaptiveMediaChromeLayout({
        compact: false,
        containerWidth: 1160,
        containerHeight: 820,
        mediaWidth: null,
        mediaHeight: null,
        previousPlacement: "bottom",
      }).placement,
    ).toBe("bottom");
  });

  it("preserves previous placement when hidden surface reports 0x0 dimensions", () => {
    expect(
      resolveAdaptiveMediaChromeLayout({
        compact: false,
        containerWidth: 0,
        containerHeight: 0,
        previousPlacement: "side",
      }).placement,
    ).toBe("side");

    expect(
      resolveAdaptiveMediaChromeLayout({
        compact: false,
        containerWidth: 0,
        containerHeight: 0,
      }).placement,
    ).toBe("bottom");
  });
});

describe("resolvePreviewZoomLayout", () => {
  it("keeps compare side-rail stage width aligned with compare row threshold", () => {
    expect(DEFAULT_COMPARE_MIN_STAGE_WIDTH).toBeGreaterThanOrEqual(DEFAULT_COMPARE_ROW_MIN_WIDTH);
    // At 980px wide with 320px rail, stage would only get 660px (< 680px), so inspector docks bottom.
    const borderline = resolvePreviewZoomLayout({
      compact: false,
      kind: "web",
      comparing: true,
      containerWidth: 980,
      containerHeight: 860,
    });
    expect(borderline.compareDirection).toBe("row");
    expect(borderline.inspectorPlacement).toBe("bottom");

    // At 1000px wide, 1000 - 320 = 680px >= 680px, so side inspector fits cleanly.
    const wideEnough = resolvePreviewZoomLayout({
      compact: false,
      kind: "web",
      comparing: true,
      containerWidth: 1000,
      containerHeight: 860,
    });
    expect(wideEnough.compareDirection).toBe("row");
    expect(wideEnough.inspectorPlacement).toBe("side");
  });

  it("defaults web, deck, pdf, and url to side Details drawer on desktop", () => {
    for (const kind of ["web", "deck", "pdf", "url"] as const) {
      const layout = resolvePreviewZoomLayout({
        compact: false,
        kind,
        comparing: false,
        containerWidth: 1400,
        containerHeight: 860,
      });
      expect(layout.inspectorPlacement).toBe("side");
      expect(layout.compareDirection).toBe("row");
    }
  });

  it("preserves previous inspector placement across 0x0 hidden measurements", () => {
    expect(
      resolvePreviewZoomLayout({
        compact: false,
        kind: "web",
        comparing: false,
        containerWidth: 0,
        containerHeight: 0,
        previousInspectorPlacement: "bottom",
      }).inspectorPlacement,
    ).toBe("bottom");

    expect(
      resolvePreviewZoomLayout({
        compact: false,
        kind: "image",
        comparing: true,
        containerWidth: 0,
        containerHeight: 0,
        previousInspectorPlacement: "side",
      }).inspectorPlacement,
    ).toBe("side");
  });

  it("routes portrait images to side Details rail and wide landscape images to bottom dock", () => {
    const portrait = resolvePreviewZoomLayout({
      compact: false,
      kind: "image",
      comparing: false,
      containerWidth: 1400,
      containerHeight: 860,
      mediaWidth: 900,
      mediaHeight: 1600,
    });
    expect(portrait.inspectorPlacement).toBe("side");

    const landscape = resolvePreviewZoomLayout({
      compact: false,
      kind: "image",
      comparing: false,
      containerWidth: 1400,
      containerHeight: 860,
      mediaWidth: 2560,
      mediaHeight: 1080,
    });
    expect(landscape.inspectorPlacement).toBe("bottom");
  });

  it("adapts inspector placement and applies hysteresis when comparing two images", () => {
    const comparingPortrait = resolvePreviewZoomLayout({
      compact: false,
      kind: "image",
      comparing: true,
      containerWidth: 1500,
      containerHeight: 860,
      mediaWidth: 900,
      mediaHeight: 1600,
    });
    expect(comparingPortrait.compareDirection).toBe("row");
    expect(comparingPortrait.inspectorPlacement).toBe("side");

    const comparingLandscape = resolvePreviewZoomLayout({
      compact: false,
      kind: "image",
      comparing: true,
      containerWidth: 1500,
      containerHeight: 860,
      mediaWidth: 1920,
      mediaHeight: 1080,
    });
    expect(comparingLandscape.compareDirection).toBe("row");
    expect(comparingLandscape.inspectorPlacement).toBe("bottom");

    // At 1500x860 with side=320, bottom=220, gap=8:
    // paneSideWidth = 586, paneBottomWidth = 746, bottomStageHeight = 640.
    // Break-even ratio = 586 / 640 = 0.915625. At 1.015x break-even, bottom wins by ~3% (< 4%).
    const nearBreakEvenWidth = Math.round((586 / 640) * 1.015 * 1000);
    expect(
      resolvePreviewZoomLayout({
        compact: false,
        kind: "image",
        comparing: true,
        containerWidth: 1500,
        containerHeight: 860,
        mediaWidth: nearBreakEvenWidth,
        mediaHeight: 1000,
        previousInspectorPlacement: "side",
      }).inspectorPlacement,
    ).toBe("side");

    const comparingNarrow = resolvePreviewZoomLayout({
      compact: false,
      kind: "web",
      comparing: true,
      containerWidth: 640,
      containerHeight: 860,
    });
    expect(comparingNarrow.compareDirection).toBe("column");
    expect(comparingNarrow.inspectorPlacement).toBe("bottom");
  });

  it("keeps mobile compact layout stacked with bottom inspector", () => {
    const mobile = resolvePreviewZoomLayout({
      compact: true,
      kind: "web",
      comparing: true,
      containerWidth: 390,
      containerHeight: 780,
    });
    expect(mobile).toEqual({
      inspectorPlacement: "bottom",
      compareDirection: "column",
    });
  });
});
