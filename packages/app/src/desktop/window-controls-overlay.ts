import { useEffect, useState } from "react";
import { isWeb } from "@/constants/platform";
import { isElectronRuntime } from "@/desktop/host";

/**
 * The browser's title bar for Vorteo installed as a desktop app window (Chrome, Edge, Brave).
 *
 * The web app manifest offers the Window Controls Overlay. The browser then shows a button in the
 * window's title bar that hides or restores the title bar, and remembers the choice for the app.
 * A page can only read that choice: no API lets it switch the title bar itself. While the title
 * bar is hidden, the browser draws its window buttons over the page, and the page must keep its
 * own controls out from under them.
 */
export interface TitlebarArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BrowserTitleBarState =
  /** The iOS or Android app: there is no browser window. */
  | { kind: "native-app" }
  /** The Vorteo desktop app draws its own title bar. */
  | { kind: "desktop-app" }
  /** The browser cannot hide its title bar for an installed app: Safari, Firefox, phones. */
  | { kind: "unsupported" }
  /** A browser that can, but Vorteo is open in a tab rather than its own app window. */
  | { kind: "browser-tab" }
  /** An installed app window that still shows the browser's title bar. */
  | { kind: "shown" }
  /** The title bar is hidden; `titlebar` is the free part of the top row, in page pixels. */
  | { kind: "hidden"; titlebar: TitlebarArea; viewportWidth: number };

interface WindowControlsOverlayLike {
  visible: boolean;
  getTitlebarAreaRect(): TitlebarArea;
}

export function resolveBrowserTitleBarState(input: {
  isNative: boolean;
  isElectron: boolean;
  overlay: WindowControlsOverlayLike | null | undefined;
  /** Opened as an installed app (display mode standalone or window-controls-overlay). */
  installedWindow: boolean;
  viewportWidth: number;
}): BrowserTitleBarState {
  if (input.isNative) return { kind: "native-app" };
  // Electron's own title bar overlay also reports through this API; Electron's chrome wins.
  if (input.isElectron) return { kind: "desktop-app" };
  if (!input.overlay) return { kind: "unsupported" };
  if (!input.installedWindow) return { kind: "browser-tab" };
  if (!input.overlay.visible) return { kind: "shown" };
  const rect = input.overlay.getTitlebarAreaRect();
  // A visible overlay always has a title bar height. Without one the geometry is not known yet;
  // the next geometry change reports it, so lay out as if the title bar were shown until then.
  if (!(rect.height > 0)) return { kind: "shown" };
  return {
    kind: "hidden",
    titlebar: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    viewportWidth: input.viewportWidth,
  };
}

function readOverlay(): WindowControlsOverlayLike | null {
  if (!isWeb || typeof navigator === "undefined") return null;
  const overlay = (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlayLike })
    .windowControlsOverlay;
  return overlay ?? null;
}

const INSTALLED_DISPLAY_MODES = [
  "(display-mode: window-controls-overlay)",
  "(display-mode: standalone)",
] as const;

function readInstalledWindow(): boolean {
  if (!isWeb || typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return INSTALLED_DISPLAY_MODES.some((query) => window.matchMedia(query).matches);
}

export function readBrowserTitleBarState(): BrowserTitleBarState {
  return resolveBrowserTitleBarState({
    isNative: !isWeb,
    isElectron: isWeb && isElectronRuntime(),
    overlay: readOverlay(),
    installedWindow: readInstalledWindow(),
    viewportWidth: isWeb && typeof window !== "undefined" ? window.innerWidth : 0,
  });
}

function sameState(a: BrowserTitleBarState, b: BrowserTitleBarState): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind !== "hidden" || b.kind !== "hidden") return true;
  return (
    a.viewportWidth === b.viewportWidth &&
    a.titlebar.x === b.titlebar.x &&
    a.titlebar.y === b.titlebar.y &&
    a.titlebar.width === b.titlebar.width &&
    a.titlebar.height === b.titlebar.height
  );
}

/** Follows the title bar as the person hides or restores it, resizes, or enters full screen. */
export function useBrowserTitleBarState(): BrowserTitleBarState {
  const [state, setState] = useState(readBrowserTitleBarState);
  useEffect(() => {
    if (!isWeb || typeof window === "undefined") return;
    const sync = () => {
      const next = readBrowserTitleBarState();
      setState((current) => (sameState(current, next) ? current : next));
    };
    const overlay = readOverlay() as (WindowControlsOverlayLike & EventTarget) | null;
    overlay?.addEventListener?.("geometrychange", sync);
    window.addEventListener("resize", sync);
    const queries = typeof window.matchMedia === "function" ? INSTALLED_DISPLAY_MODES : [];
    const lists = queries.map((query) => window.matchMedia(query));
    for (const list of lists) list.addEventListener?.("change", sync);
    sync();
    return () => {
      overlay?.removeEventListener?.("geometrychange", sync);
      window.removeEventListener("resize", sync);
      for (const list of lists) list.removeEventListener?.("change", sync);
    };
  }, []);
  return state;
}
