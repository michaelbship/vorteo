import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  resolveBrowserTitleBarState,
  type BrowserTitleBarState,
} from "@/desktop/window-controls-overlay";
import {
  intersectWindowChromeCorners,
  resolveHasOwnedWindowChromeObstruction,
  resolveWindowChromeObstruction,
  resolveWindowChromeSafeArea,
} from "@/utils/desktop-window";

// Brave on macOS with the title bar hidden: traffic lights on the left, its buttons on the right.
const HIDDEN_TITLE_BAR: BrowserTitleBarState = {
  kind: "hidden",
  titlebar: { x: 80, y: 0, width: 1000, height: 36 },
  viewportWidth: 1200,
};

describe("browser title bar", () => {
  it("keeps the top row clear of the browser's window buttons while its title bar is hidden", () => {
    expect(
      resolveWindowChromeObstruction({
        mode: null,
        isFullscreen: false,
        browserTitleBar: HIDDEN_TITLE_BAR,
      }),
    ).toEqual({ topLeft: { width: 80, height: 36 }, topRight: { width: 120, height: 36 } });
    // Windows and Linux draw every window button on the right.
    expect(
      resolveWindowChromeObstruction({
        mode: null,
        isFullscreen: false,
        browserTitleBar: { ...HIDDEN_TITLE_BAR, titlebar: { x: 0, y: 0, width: 1050, height: 33 } },
      }),
    ).toEqual({ topLeft: null, topRight: { width: 150, height: 33 } });
    // Interface zoom shrinks layout pixels; the buttons keep their size on screen.
    expect(
      resolveWindowChromeObstruction({
        mode: null,
        isFullscreen: false,
        browserTitleBar: HIDDEN_TITLE_BAR,
        interfaceScale: 2,
      }),
    ).toEqual({ topLeft: { width: 40, height: 18 }, topRight: { width: 60, height: 18 } });
    // A shown title bar sits above the page, and the desktop app keeps its own chrome.
    expect(
      resolveWindowChromeObstruction({
        mode: null,
        isFullscreen: false,
        browserTitleBar: { kind: "shown" },
      }),
    ).toEqual({ topLeft: null, topRight: null });
    expect(
      resolveWindowChromeObstruction({
        mode: "native-mac",
        isFullscreen: false,
        browserTitleBar: HIDDEN_TITLE_BAR,
      }),
    ).toEqual({ topLeft: { width: 78, height: 45 }, topRight: null });
  });

  it("reads the title bar only where the browser offers it", () => {
    const overlay = (visible: boolean, height = 36) => ({
      visible,
      getTitlebarAreaRect: () => ({ x: 80, y: 0, width: 1000, height }),
    });
    const read = (input: Partial<Parameters<typeof resolveBrowserTitleBarState>[0]>) =>
      resolveBrowserTitleBarState({
        isNative: false,
        isElectron: false,
        overlay: overlay(true),
        displayMode: "window-controls-overlay",
        viewportWidth: 1200,
        ...input,
      }).kind;
    // A window installed while the manifest was unavailable keeps minimal UI until reopened.
    expect(read({ displayMode: "minimal-ui", overlay: overlay(false) })).toBe("minimal-ui");
    expect(read({})).toBe("hidden");
    expect(read({ displayMode: "standalone", overlay: overlay(false) })).toBe("shown");
    expect(read({ displayMode: "browser", overlay: overlay(false) })).toBe("browser-tab");
    // Full screen masks standalone and overlay display modes even with the overlay enabled.
    expect(read({ displayMode: "fullscreen" })).toBe("fullscreen");
    expect(read({ displayMode: "fullscreen", overlay: overlay(false) })).toBe("fullscreen");
    expect(read({ overlay: undefined })).toBe("unsupported");
    // Electron's own title bar overlay reports through the same API.
    expect(read({ isElectron: true })).toBe("desktop-app");
    expect(read({ isNative: true, overlay: undefined })).toBe("native-app");
    // Visible without a title bar height yet: wait for the geometry instead of guessing.
    expect(read({ overlay: overlay(true, 0) })).toBe("shown");
  });

  it("offers the hideable title bar to installed desktop windows and keeps phone installs unchanged", () => {
    const publicDir = path.resolve(__dirname, "../../public");
    const html = readFileSync(path.join(publicDir, "index.html"), "utf8");
    const href = /<link rel="manifest" href="\/([^"]+)"/.exec(html)?.[1];
    expect(href).toBeTruthy();
    // A Lab's live interface serves the manifest only to the signed-in owner, and a browser
    // sends no cookie for it without this. The phone then refuses to install the app.
    expect(html).toMatch(/<link rel="manifest"[^>]*crossorigin="use-credentials"/);
    const manifest = JSON.parse(readFileSync(path.join(publicDir, href!), "utf8"));
    expect(manifest.display_override).toEqual(["window-controls-overlay"]);
    // Browsers without the overlay, including phones, fall back to these.
    expect(manifest).toMatchObject({ id: "/", display: "standalone", orientation: "portrait" });
  });
});

describe("window chrome", () => {
  it("has no corner obstruction outside Electron or in fullscreen", () => {
    expect(resolveWindowChromeObstruction({ mode: null, isFullscreen: false })).toEqual({
      topLeft: null,
      topRight: null,
    });
    expect(resolveWindowChromeObstruction({ mode: "native-mac", isFullscreen: true })).toEqual({
      topLeft: null,
      topRight: null,
    });
  });

  it("places native controls in their physical top corner", () => {
    expect(resolveWindowChromeObstruction({ mode: "native-mac", isFullscreen: false })).toEqual({
      topLeft: { width: 78, height: 45 },
      topRight: null,
    });
    expect(resolveWindowChromeObstruction({ mode: "custom-windows", isFullscreen: false })).toEqual(
      { topLeft: null, topRight: { width: 138, height: 36 } },
    );
    expect(resolveWindowChromeObstruction({ mode: "custom-linux", isFullscreen: false })).toEqual({
      topLeft: null,
      topRight: { width: 108, height: 36 },
    });
  });

  it("insets and reserves only claimed corners", () => {
    const obstruction = { topLeft: { width: 80, height: 28 }, topRight: { width: 48, height: 32 } };
    expect(
      resolveWindowChromeSafeArea({ obstruction, corners: "top-left", placement: "inline" }),
    ).toEqual({ paddingLeft: 80, paddingRight: 0 });
    expect(
      resolveWindowChromeSafeArea({ obstruction, corners: "top-right", placement: "below" }),
    ).toEqual({ height: 32 });
    expect(
      resolveWindowChromeSafeArea({ obstruction, corners: "both", placement: "below" }),
    ).toEqual({ height: 32 });
    expect(
      resolveWindowChromeSafeArea({ obstruction, corners: "top-right", placement: "inline" }),
    ).toEqual({ paddingLeft: 0, paddingRight: 48 });
  });

  it("intersects identical and empty corner claims", () => {
    expect(intersectWindowChromeCorners("both", "both")).toBe("both");
    expect(intersectWindowChromeCorners("top-left", "top-left")).toBe("top-left");
    expect(intersectWindowChromeCorners("none", "both")).toBe("none");
    expect(intersectWindowChromeCorners("both", "none")).toBe("none");
    expect(intersectWindowChromeCorners("both", "top-left")).toBe("top-left");
    expect(intersectWindowChromeCorners("top-right", "both")).toBe("top-right");
    expect(intersectWindowChromeCorners("top-left", "top-right")).toBe("none");
  });

  it("reports an obstruction only when the surface owns its corner", () => {
    const obstruction = {
      topLeft: { width: 78, height: 45 },
      topRight: { width: 140, height: 48 },
    };

    expect(
      resolveHasOwnedWindowChromeObstruction({
        obstruction,
        corners: "top-left",
        corner: "top-left",
      }),
    ).toBe(true);
    expect(
      resolveHasOwnedWindowChromeObstruction({
        obstruction,
        corners: "top-left",
        corner: "top-right",
      }),
    ).toBe(false);
    expect(
      resolveHasOwnedWindowChromeObstruction({
        obstruction: { topLeft: null, topRight: null },
        corners: "both",
        corner: "top-right",
      }),
    ).toBe(false);
  });
});
