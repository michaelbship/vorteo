import { useCallback, useEffect, type RefObject } from "react";
import type { ViewportPoint, ViewportSize } from "./geometry";
import type { ZoomableViewportProps } from "./types";

type ClientPoint = Pick<MouseEvent, "clientX" | "clientY">;

// Chromium reports a trackpad pinch as Ctrl+wheel. Safari sends GestureEvents
// instead. Touchscreens already supply pointer pairs, including on iPad.
export function useViewportZoomEvents(
  ref: RefObject<HTMLDivElement | null>,
  viewport: ViewportSize | null,
  pointers: RefObject<Map<number, ViewportPoint>>,
  activation: ZoomableViewportProps["wheelActivation"],
  zoomAt: (factor: number, point: ViewportPoint) => void,
) {
  const toLocal = useCallback(
    (event: ClientPoint) => {
      const rect = ref.current?.getBoundingClientRect();
      if (!viewport || !rect?.width || !rect.height) return { x: 0, y: 0 };
      return {
        x: ((event.clientX - rect.left) * viewport.width) / rect.width,
        y: ((event.clientY - rect.top) * viewport.height) / rect.height,
      };
    },
    [ref, viewport],
  );

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !viewport) return;
    let gestureScale: number | null = null;
    function wheel(event: WheelEvent) {
      if (activation === "modifier" && !event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (gestureScale !== null) return;
      const factor = Math.min(1.25, Math.max(0.8, Math.exp(-event.deltaY * 0.01)));
      zoomAt(factor, toLocal(event));
    }
    function gesture(event: Event) {
      event.preventDefault();
      if (event.type === "gestureend" || pointers.current.size >= 2) {
        gestureScale = null;
        return;
      }
      const input = event as MouseEvent & { scale: number };
      if (!Number.isFinite(input.scale) || input.scale <= 0) return;
      if (event.type === "gesturechange" && gestureScale !== null) {
        zoomAt(input.scale / gestureScale, toLocal(input));
      }
      gestureScale = input.scale;
    }
    const events = ["gesturestart", "gesturechange", "gestureend"];
    canvas.addEventListener("wheel", wheel, { passive: false });
    for (const name of events) canvas.addEventListener(name, gesture, { passive: false });
    return () => {
      canvas.removeEventListener("wheel", wheel);
      for (const name of events) canvas.removeEventListener(name, gesture);
    };
  }, [activation, pointers, ref, toLocal, viewport, zoomAt]);
  return toLocal;
}
