import { useCallback, useRef, type RefObject } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

export const OVERVIEW_SCROLL_BOTTOM_THRESHOLD = 24;

export interface ScrollableEndTarget {
  scrollToEnd: (options?: { animated: boolean }) => void;
  getScrollableNode?: () => unknown;
}

export function isScrolledNearBottom(metrics: {
  contentOffsetY: number;
  layoutHeight: number;
  contentHeight: number;
}): boolean {
  const { contentOffsetY, layoutHeight, contentHeight } = metrics;
  if (![contentOffsetY, layoutHeight, contentHeight].every(Number.isFinite)) {
    return true;
  }
  if (contentHeight <= layoutHeight + OVERVIEW_SCROLL_BOTTOM_THRESHOLD) {
    return true;
  }
  return contentHeight - layoutHeight - contentOffsetY <= OVERVIEW_SCROLL_BOTTOM_THRESHOLD;
}

function readDomScrollMetrics(
  target: ScrollableEndTarget | null,
): { scrollTop: number; clientHeight: number; scrollHeight: number } | null {
  const node = target?.getScrollableNode?.();
  if (
    !node ||
    typeof node !== "object" ||
    !("scrollTop" in node) ||
    !("clientHeight" in node) ||
    !("scrollHeight" in node)
  ) {
    return null;
  }
  const { scrollTop, clientHeight, scrollHeight } = node as {
    scrollTop: unknown;
    clientHeight: unknown;
    scrollHeight: unknown;
  };
  if (
    typeof scrollTop !== "number" ||
    typeof clientHeight !== "number" ||
    typeof scrollHeight !== "number"
  ) {
    return null;
  }
  return { scrollTop, clientHeight, scrollHeight };
}

/**
 * Tracks whether a scrollable overview container is pinned to the bottom so live updates keep
 * following new rows when the reader is at the bottom, without yanking them away when they
 * scroll up to read an earlier thinking trace or tool call.
 */
export function useStickToBottomScroll(scrollRef: RefObject<ScrollableEndTarget | null>) {
  const stickToBottomRef = useRef(true);
  const previousContentHeightRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef<number | null>(null);

  const resetStickToBottom = useCallback(() => {
    stickToBottomRef.current = true;
    previousContentHeightRef.current = null;
    lastScrollTopRef.current = null;
  }, []);

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
    const offsetY = contentOffset.y;
    const layoutHeight = layoutMeasurement.height;
    const contentHeight = contentSize.height;

    const nearCurrentBottom = isScrolledNearBottom({
      contentOffsetY: offsetY,
      layoutHeight,
      contentHeight,
    });

    if (nearCurrentBottom) {
      stickToBottomRef.current = true;
      if (Number.isFinite(contentHeight) && contentHeight > 0) {
        previousContentHeightRef.current = contentHeight;
      }
    } else {
      const scrolledUp =
        lastScrollTopRef.current !== null && offsetY < lastScrollTopRef.current - 1;
      const previousHeight = previousContentHeightRef.current;
      const nearPreviousBottom =
        previousHeight !== null &&
        contentHeight > previousHeight &&
        isScrolledNearBottom({
          contentOffsetY: offsetY,
          layoutHeight,
          contentHeight: previousHeight,
        });

      // Only unpin when the user actually moved up or is away from the previous bottom; a queued
      // scroll event landing right after contentHeight grew must not break stick-to-bottom.
      if (scrolledUp || !nearPreviousBottom) {
        stickToBottomRef.current = false;
        if (Number.isFinite(contentHeight) && contentHeight > 0) {
          previousContentHeightRef.current = contentHeight;
        }
      }
    }

    if (Number.isFinite(offsetY)) {
      lastScrollTopRef.current = offsetY;
    }
  }, []);

  const scrollToLatestIfSticky = useCallback(
    (nextContentHeight?: number) => {
      const target = scrollRef.current;
      const dom = readDomScrollMetrics(target);
      const previousHeight = previousContentHeightRef.current;

      // Guard against fast upward scrolls that occurred within React Native's scrollEventThrottle
      // window before onScroll delivered the updated offset.
      if (stickToBottomRef.current && dom && dom.clientHeight > 0 && previousHeight !== null) {
        if (
          !isScrolledNearBottom({
            contentOffsetY: dom.scrollTop,
            layoutHeight: dom.clientHeight,
            contentHeight: previousHeight,
          })
        ) {
          stickToBottomRef.current = false;
        }
      }

      const resolvedHeight =
        typeof nextContentHeight === "number" && Number.isFinite(nextContentHeight)
          ? nextContentHeight
          : (dom?.scrollHeight ?? null);
      if (resolvedHeight !== null && resolvedHeight > 0) {
        previousContentHeightRef.current = resolvedHeight;
      }

      if (!stickToBottomRef.current) return;
      target?.scrollToEnd({ animated: false });
      const after = readDomScrollMetrics(target);
      if (after) {
        lastScrollTopRef.current = after.scrollTop;
        if (after.scrollHeight > 0) {
          previousContentHeightRef.current = after.scrollHeight;
        }
      }
    },
    [scrollRef],
  );

  const handleContentSizeChange = useCallback(
    (_width: number, height: number) => {
      scrollToLatestIfSticky(height);
    },
    [scrollToLatestIfSticky],
  );

  return {
    handleScroll,
    handleContentSizeChange,
    scrollToLatestIfSticky,
    resetStickToBottom,
  };
}
