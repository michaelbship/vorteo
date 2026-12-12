import { useCallback, useEffect, useRef, useState } from "react";
import type { LayoutChangeEvent } from "react-native";
import { create } from "zustand";

/**
 * Whether the sidebar's scrolling list overflows its viewport and scrolls underneath the footer
 * block. A horizontal cut line is drawn at the top of the footer block only when true.
 */
export const useSidebarListReach = create<{
  reaches: boolean;
  setReaches: (reaches: boolean) => void;
}>((set) => ({
  reaches: false,
  setReaches: (reaches) => set((state) => (state.reaches === reaches ? state : { reaches })),
}));

/** Layout and content-size handlers for the sidebar list's scroll view. */
export function useSidebarListReachReporter(forward?: (width: number, height: number) => void): {
  onLayout: (event: LayoutChangeEvent) => void;
  onContentSizeChange: (width: number, height: number) => void;
} {
  const setReaches = useSidebarListReach((state) => state.setReaches);
  const sizes = useRef({ viewport: 0, content: 0 });
  const update = useCallback(() => {
    const { viewport, content } = sizes.current;
    // Draw the cut line only when the list genuinely overflows and scrolls underneath the footer.
    setReaches(viewport > 0 && content > viewport + 1);
  }, [setReaches]);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      sizes.current.viewport = event.nativeEvent.layout.height;
      update();
    },
    [update],
  );
  const onContentSizeChange = useCallback(
    (width: number, height: number) => {
      sizes.current.content = height;
      update();
      forward?.(width, height);
    },
    [forward, update],
  );
  useEffect(() => () => setReaches(false), [setReaches]);
  return { onLayout, onContentSizeChange };
}

/** Local scroll-overflow tracker for an independent sidebar scroll region (such as Settings). */
export function useScrollOverflow(): {
  overflows: boolean;
  onLayout: (event: LayoutChangeEvent) => void;
  onContentSizeChange: (width: number, height: number) => void;
} {
  const [overflows, setOverflows] = useState(false);
  const sizes = useRef({ viewport: 0, content: 0 });
  const update = useCallback(() => {
    const { viewport, content } = sizes.current;
    setOverflows(viewport > 0 && content > viewport + 1);
  }, []);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      sizes.current.viewport = event.nativeEvent.layout.height;
      update();
    },
    [update],
  );
  const onContentSizeChange = useCallback(
    (_width: number, height: number) => {
      sizes.current.content = height;
      update();
    },
    [update],
  );
  return { overflows, onLayout, onContentSizeChange };
}
