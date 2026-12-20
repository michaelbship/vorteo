import { describe, expect, it } from "vitest";
import {
  CHROME_HYSTERESIS_FACTOR,
  resolveAdaptiveMediaChromeLayout,
} from "./adaptive-media-layout";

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
