import { describe, expect, it, vi } from "vitest";
import { createPageAttention, installPageAttention, pageAttentionClock } from "./page-attention";

function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    now: () => now,
    setTimeout(callback: () => void, ms: number) {
      const id = next++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout(handle: unknown) {
      timers.delete(handle as number);
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].callback();
      }
      now = end;
    },
  };
}

// A window stand-in whose document visibility the test sets; `visibilitychange` bubbles from the
// document to the window in browsers, so the window receives it.
function fakePage(initial: DocumentVisibilityState) {
  const target = Object.assign(new EventTarget(), { document: { visibilityState: initial } });
  return {
    target,
    setVisibility(state: DocumentVisibilityState) {
      target.document.visibilityState = state;
      target.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

describe("page attention", () => {
  it("lapses after the timeout or when hidden, ignores blur, and returns on input", () => {
    const clock = fakeClock();
    const page = fakePage("visible");
    const attention = createPageAttention({ target: page.target, clock: clock, timeoutMs: 1000 });
    let changes = 0;
    const unsubscribe = attention.subscribe(() => changes++);

    clock.advance(600);
    page.target.dispatchEvent(new Event("pointermove"));
    clock.advance(900);
    expect(attention.isAttended()).toBe(true);
    clock.advance(200);
    expect(attention.isAttended()).toBe(false);

    page.target.dispatchEvent(new Event("keydown"));
    expect(attention.isAttended()).toBe(true);

    // A window that loses focus is still on screen, for example on a second display.
    page.target.dispatchEvent(new Event("blur"));
    clock.advance(500);
    expect(attention.isAttended()).toBe(true);

    page.setVisibility("hidden");
    expect(attention.isAttended()).toBe(false);
    expect(changes).toBe(3);

    unsubscribe();
    page.target.dispatchEvent(new Event("pointerdown"));
    expect(changes).toBe(3);
  });

  it("wakes when the page becomes visible again, without focus or input", () => {
    const clock = fakeClock();
    const page = fakePage("hidden");
    const attention = createPageAttention({ target: page.target, clock: clock, timeoutMs: 1000 });
    const unsubscribe = attention.subscribe(() => {});
    expect(attention.isAttended()).toBe(false);

    page.setVisibility("visible");
    expect(attention.isAttended()).toBe(true);
    clock.advance(999);
    expect(attention.isAttended()).toBe(true);
    clock.advance(1);
    expect(attention.isAttended()).toBe(false);

    page.target.dispatchEvent(new Event("pageshow"));
    expect(attention.isAttended()).toBe(true);
    unsubscribe();
  });

  it("keeps the last use when marks unmount and mount again", () => {
    const clock = fakeClock();
    const page = fakePage("visible");
    const attention = createPageAttention({ target: page.target, clock: clock, timeoutMs: 1000 });

    let unsubscribe = attention.subscribe(() => {});
    clock.advance(800);
    unsubscribe();
    clock.advance(100);
    unsubscribe = attention.subscribe(() => {});
    expect(attention.isAttended()).toBe(true);
    clock.advance(100);
    expect(attention.isAttended()).toBe(false);
    unsubscribe();

    // Nobody used the page while no mark was shown, so a new mark starts still.
    clock.advance(5000);
    unsubscribe = attention.subscribe(() => {});
    expect(attention.isAttended()).toBe(false);
    unsubscribe();

    // Use while no mark is shown still counts.
    page.target.dispatchEvent(new Event("pointermove"));
    clock.advance(500);
    unsubscribe = attention.subscribe(() => {});
    expect(attention.isAttended()).toBe(true);
    unsubscribe();
  });

  it("counts a click or an edit with no pointer or key event as use", () => {
    for (const type of ["click", "input"]) {
      const clock = fakeClock();
      const page = fakePage("visible");
      const attention = createPageAttention({ target: page.target, clock: clock, timeoutMs: 1000 });
      attention.subscribe(() => {});
      clock.advance(900);
      page.target.dispatchEvent(new Event(type));
      clock.advance(900);
      expect(attention.isAttended()).toBe(true);
    }
  });

  it("stays attended while the pointer rests over an embedded frame or focus is inside one", () => {
    const clock = fakeClock();
    const page = fakePage("visible");
    const frame = { tagName: "IFRAME" };
    const document = page.target.document as {
      visibilityState: DocumentVisibilityState;
      activeElement?: unknown;
      hasFocus?: () => boolean;
    };
    const attention = createPageAttention({ target: page.target, clock: clock, timeoutMs: 1000 });
    attention.subscribe(() => {});

    // Pointer moves into a preview: input inside it never reaches this page.
    const over = new Event("pointerover");
    Object.defineProperty(over, "target", { value: frame });
    page.target.dispatchEvent(over);
    clock.advance(5000);
    expect(attention.isAttended()).toBe(true);
    const out = new Event("pointerout");
    Object.defineProperty(out, "target", { value: frame });
    page.target.dispatchEvent(out);
    clock.advance(1100);
    expect(attention.isAttended()).toBe(false);

    // Focus inside the frame, for example after clicking into a document preview.
    page.target.dispatchEvent(new Event("pointerdown"));
    document.activeElement = frame;
    document.hasFocus = () => true;
    clock.advance(5000);
    expect(attention.isAttended()).toBe(true);
    document.activeElement = null;
    clock.advance(1100);
    expect(attention.isAttended()).toBe(false);
  });

  it("replaces the page's previous store instead of stacking its listeners", () => {
    const clock = fakeClock();
    const page = fakePage("visible");
    let added = 0;
    let removed = 0;
    const add = page.target.addEventListener.bind(page.target);
    const remove = page.target.removeEventListener.bind(page.target);
    page.target.addEventListener = (...args: Parameters<EventTarget["addEventListener"]>) => {
      added++;
      add(...args);
    };
    page.target.removeEventListener = (...args: Parameters<EventTarget["removeEventListener"]>) => {
      removed++;
      remove(...args);
    };
    installPageAttention({ target: page.target, clock: clock });
    const perStore = added;
    installPageAttention({ target: page.target, clock: clock });
    installPageAttention({ target: page.target, clock: clock });
    expect(added - removed).toBe(perStore);
  });

  it("forgets a frame the pointer was over once the page itself receives pointer input", () => {
    const clock = fakeClock();
    const page = fakePage("visible");
    const attention = createPageAttention({ target: page.target, clock: clock, timeoutMs: 1000 });
    attention.subscribe(() => {});
    const over = new Event("pointerover");
    Object.defineProperty(over, "target", { value: { tagName: "IFRAME" } });
    page.target.dispatchEvent(over);
    // The preview is removed under the pointer: no pointerout arrives, but the page sees movement.
    page.target.dispatchEvent(new Event("pointermove"));
    clock.advance(1100);
    expect(attention.isAttended()).toBe(false);
  });

  it("forgets a frame the pointer was over once the page hides", () => {
    const clock = fakeClock();
    const page = fakePage("visible");
    const attention = createPageAttention({ target: page.target, clock: clock, timeoutMs: 1000 });
    attention.subscribe(() => {});
    const over = new Event("pointerover");
    Object.defineProperty(over, "target", { value: { tagName: "IFRAME" } });
    page.target.dispatchEvent(over);
    // Switching tabs with the keyboard hides the page without sending pointerout on the iframe.
    page.setVisibility("hidden");
    expect(attention.isAttended()).toBe(false);
    page.setVisibility("visible");
    clock.advance(1100);
    expect(attention.isAttended()).toBe(false);
  });

  it("ends attention after the idle period of elapsed time even when the wall clock jumps back", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
    try {
      const page = fakePage("visible");
      const attention = createPageAttention({
        target: page.target,
        clock: pageAttentionClock,
        timeoutMs: 1000,
      });
      attention.subscribe(() => {});
      // The system clock is corrected an hour back; elapsed time keeps running.
      vi.setSystemTime(Date.now() - 3_600_000);
      vi.advanceTimersByTime(1100);
      expect(attention.isAttended()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
