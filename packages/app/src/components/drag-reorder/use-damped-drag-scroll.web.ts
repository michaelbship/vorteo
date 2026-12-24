import { useCallback, useEffect, useRef } from "react";
import type { DragStartEvent } from "@dnd-kit/core";
import { getEventCoordinates, isKeyboardEvent, type Coordinates } from "@dnd-kit/utilities";
import { findVerticalScrollContainer, startDampedAutoScroll } from "./damped-auto-scroll";
import type { DragPickup } from "./pointer-activation";

interface DragScrollEvents {
  onScrolled?: () => void;
  onPointerMove?: (point: Coordinates) => void;
}

export function useDampedDragScroll(pickup: DragPickup) {
  const cleanup = useRef<(() => void) | null>(null);
  const stop = useCallback(() => {
    cleanup.current?.();
    cleanup.current = null;
  }, []);

  useEffect(() => stop, [pickup, stop]);

  const start = useCallback(
    (event: DragStartEvent, events?: DragScrollEvents) => {
      stop();
      const { activatorEvent } = event;
      if (pickup !== "pressAndHold" || isKeyboardEvent(activatorEvent)) return;
      const target = activatorEvent.target;
      if (!(target instanceof Element)) return;

      const container = findVerticalScrollContainer(target);

      let pointerY = getEventCoordinates(activatorEvent)?.y ?? null;
      const track = (move: MouseEvent | TouchEvent) => {
        const point = getEventCoordinates(move);
        if (!point) return;
        pointerY = point.y;
        events?.onPointerMove?.(point);
      };
      // dnd-kit uses mouse and touch sensors. A touch pointer can be cancelled by the browser.
      window.addEventListener("mousemove", track);
      window.addEventListener("touchmove", track);
      const stopScrolling = container
        ? startDampedAutoScroll({
            getScrollContainer: () => container,
            getPointerY: () => pointerY,
            onScrolled: events?.onScrolled,
          })
        : null;
      cleanup.current = () => {
        stopScrolling?.();
        window.removeEventListener("mousemove", track);
        window.removeEventListener("touchmove", track);
      };
    },
    [pickup, stop],
  );

  return { start, stop };
}
