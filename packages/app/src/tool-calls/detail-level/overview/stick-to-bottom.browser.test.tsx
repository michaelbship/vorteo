import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { useEffect, useRef } from "react";
import { Text, View } from "react-native";
import { ScrollView } from "@/components/ui/scroll-view";
import { useStickToBottomScroll } from "./stick-to-bottom";

const SCROLL_STYLE = { maxHeight: 240 };
const ROW_STYLE = { height: 60, justifyContent: "center" as const };

function AccordionScrollHarness({ rowCount, expanded }: { rowCount: number; expanded: boolean }) {
  const scrollRef = useRef<ScrollView>(null);
  const { handleScroll, handleContentSizeChange, resetStickToBottom } =
    useStickToBottomScroll(scrollRef);

  useEffect(() => {
    if (!expanded) {
      resetStickToBottom();
    }
  }, [expanded, resetStickToBottom]);

  if (!expanded) return null;

  return (
    <ScrollView
      ref={scrollRef}
      style={SCROLL_STYLE}
      nestedScrollEnabled
      scrollEventThrottle={16}
      onScroll={handleScroll}
      onContentSizeChange={handleContentSizeChange}
    >
      {Array.from({ length: rowCount }, (_, index) => (
        <View key={index} style={ROW_STYLE}>
          <Text>{`Accordion row ${index + 1}`}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

function findScroller(rootEl: HTMLElement): HTMLElement {
  const candidates = Array.from(rootEl.querySelectorAll<HTMLElement>("*"));
  const found = candidates.find((el) => el.scrollHeight > el.clientHeight && el.clientHeight > 0);
  if (!found) throw new Error("Expected an overflowing ScrollView");
  return found;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  container?.remove();
  container = null;
});

describe("useStickToBottomScroll", () => {
  it("follows new rows when at the bottom, stays put when scrolled up, and resumes when returned to the bottom", async () => {
    await page.viewport(1024, 900);
    container = document.createElement("div");
    container.style.width = "640px";
    document.body.appendChild(container);
    root = createRoot(container);

    flushSync(() => {
      root!.render(<AccordionScrollHarness rowCount={10} expanded />);
    });

    await expect
      .poll(() => {
        const scroller = findScroller(container!);
        return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
      })
      .toBeLessThanOrEqual(4);

    const scroller = findScroller(container);

    // Adding rows while at the bottom keeps scrolling to the new bottom.
    const initialHeight = scroller.scrollHeight;
    flushSync(() => {
      root!.render(<AccordionScrollHarness rowCount={12} expanded />);
    });

    await expect.poll(() => scroller.scrollHeight).toBeGreaterThan(initialHeight);
    await expect
      .poll(() => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop)
      .toBeLessThanOrEqual(4);

    // Scrolling up unpins auto-scroll so new rows do not yank the reader back down.
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll"));

    const heightWhileReading = scroller.scrollHeight;
    flushSync(() => {
      root!.render(<AccordionScrollHarness rowCount={15} expanded />);
    });

    await expect.poll(() => scroller.scrollHeight).toBeGreaterThan(heightWhileReading);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(scroller.scrollTop).toBe(0);

    // Returning to the bottom resumes auto-scrolling on subsequent rows.
    scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
    scroller.dispatchEvent(new Event("scroll"));

    const heightAtBottomAgain = scroller.scrollHeight;
    flushSync(() => {
      root!.render(<AccordionScrollHarness rowCount={18} expanded />);
    });

    await expect.poll(() => scroller.scrollHeight).toBeGreaterThan(heightAtBottomAgain);
    await expect
      .poll(() => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop)
      .toBeLessThanOrEqual(4);
  });
});
