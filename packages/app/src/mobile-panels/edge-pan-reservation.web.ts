import { useCallback, useEffect, useRef } from "react";
import type { View } from "react-native";
import { type EdgeSwipe, resolveMobilePanelGestureIntent } from "./gesture-intent";

interface EdgeTouch {
  x: number;
  y: number;
  time: number;
  claimed: boolean;
  identity: string;
}

/** Reserve only an intentional edge pan before a nested browser scroller cancels its pointer. */
export function useEdgePanReservation(
  side: "left" | "right",
  canStart: () => boolean,
  identity: () => string | null,
  swipe?: EdgeSwipe,
) {
  const ref = useRef<View | null>(null);
  const current = useRef({ side, canStart, identity, swipe });
  current.current = { side, canStart, identity, swipe };
  const session = useRef<EdgeTouch | null>(null);
  const reset = useCallback(() => {
    const pending = session.current;
    session.current = null;
    if (pending?.claimed) current.current.swipe?.finish(false);
  }, []);
  useEffect(() => {
    const node = ref.current as unknown;
    if (!(node instanceof HTMLElement)) return;
    const down = (event: TouchEvent) => {
      reset();
      if (event.touches.length !== 1 || !current.current.canStart()) return;
      if (current.current.swipe && document.getSelection()?.isCollapsed === false) return;
      const touch = event.touches[0];
      const atEdge =
        current.current.side === "left"
          ? touch.clientX <= 32
          : touch.clientX >= document.documentElement.clientWidth - 32;
      const token = current.current.identity();
      if (atEdge && token !== null)
        session.current = {
          x: touch.clientX,
          y: touch.clientY,
          time: event.timeStamp,
          claimed: false,
          identity: token,
        };
    };
    const move = (event: TouchEvent) => {
      const start = session.current;
      if (!start) return;
      if (event.touches.length !== 1 || current.current.identity() !== start.identity) {
        reset();
        return;
      }
      const { swipe: driver } = current.current;
      // Give long presses and the browser's selection handles ownership of this touch.
      if (
        driver &&
        !start.claimed &&
        (document.getSelection()?.isCollapsed === false || event.timeStamp - start.time > 350)
      ) {
        reset();
        return;
      }
      const touch = event.touches[0];
      const intent = resolveMobilePanelGestureIntent({
        deltaX: touch.clientX - start.x,
        deltaY: touch.clientY - start.y,
        direction: current.current.side === "left" ? 1 : -1,
        openGesturesBlocked: false,
      });
      if (intent === "fail" && !start.claimed) {
        reset();
        return;
      }
      if (intent === "activate") start.claimed = true;
      if (!start.claimed) return;
      if (event.cancelable) event.preventDefault();
      driver?.move?.(touch.clientX - start.x);
    };
    const end = (event: TouchEvent) => {
      const start = session.current;
      const edge = current.current;
      const touch = event.changedTouches[0];
      if (!touch || !edge.swipe || !start?.claimed || edge.identity() !== start.identity) {
        reset();
        return;
      }
      session.current = null;
      const delta = (touch.clientX - start.x) * (edge.side === "left" ? 1 : -1);
      const velocity = delta / Math.max(1, event.timeStamp - start.time);
      edge.swipe.finish(delta > document.documentElement.clientWidth / 3 || velocity > 0.5);
    };
    node.addEventListener("touchstart", down, { capture: true, passive: true });
    node.addEventListener("touchmove", move, { capture: true, passive: false });
    node.addEventListener("touchend", end, { capture: true, passive: true });
    node.addEventListener("touchcancel", reset, { capture: true, passive: true });
    node.addEventListener("pointercancel", reset, true);
    return () => {
      node.removeEventListener("touchstart", down, true);
      node.removeEventListener("touchmove", move, true);
      node.removeEventListener("touchend", end, true);
      node.removeEventListener("touchcancel", reset, true);
      node.removeEventListener("pointercancel", reset, true);
      reset();
    };
  }, [reset]);
  return { ref, reset };
}
