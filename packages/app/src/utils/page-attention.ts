import { useSyncExternalStore } from "react";

/** How long after the last use the page counts as unattended. */
export const PAGE_ATTENTION_TIMEOUT_MS = 300_000;

/**
 * The idle stop: decorative status marks hold still on an unattended page. Set false to keep them
 * moving whenever the page is visible, for example to measure what they cost.
 */
export const PAGE_ATTENTION_IDLE_STOP = true;

// `click` covers activation with no pointer or key event (assistive technology); `input` covers
// edits with no key event (dictation, paste from a menu). Scrolling is not use: a thread's own
// streaming output scrolls the page.
const INPUT_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "touchstart",
  "click",
  "input",
] as const;

interface AttentionClock<Handle> {
  now(): number;
  setTimeout(callback: () => void, ms: number): Handle;
  clearTimeout(handle: Handle): void;
}

interface PageAttentionOptions<Handle> {
  target: AttentionTarget;
  clock: AttentionClock<Handle>;
  timeoutMs?: number;
}

type AttentionTarget = Pick<Window, "addEventListener" | "removeEventListener"> & {
  readonly document: Pick<Document, "visibilityState"> & {
    readonly activeElement?: unknown;
    hasFocus?(): boolean;
    addEventListener?: Document["addEventListener"];
    removeEventListener?: Document["removeEventListener"];
  };
};

function isEmbeddedFrame(node: unknown): boolean {
  return (
    typeof node === "object" && node !== null && "tagName" in node && node.tagName === "IFRAME"
  );
}

/**
 * Whether someone is using the page: it is visible, and its last use was under `timeoutMs` ago.
 * Use is pointer, key, wheel or touch input, the window gaining focus, or the page becoming
 * visible again. Losing window focus alone does not end attention, so a page on a second screen
 * or behind another window keeps moving until the timeout; the page being hidden ends it at once.
 * Decorative status animations follow this so a page left open stops drawing frames.
 *
 * Input inside an embedded frame, such as a document preview, never reaches this page. While the
 * pointer rests over a frame or focus is inside one, someone may be using it, so the page stays
 * attended until the pointer leaves or focus returns.
 *
 * Input listeners stay attached for the page's life and only record a time, so marks that unmount
 * and mount again later do not hand an unused page a fresh period. One timer per idle period,
 * armed only while something subscribes, decides when attention lapses.
 */
export function createPageAttention<Handle>({
  target,
  clock,
  timeoutMs = PAGE_ATTENTION_TIMEOUT_MS,
}: PageAttentionOptions<Handle>) {
  const listeners = new Set<() => void>();
  // Opening the page counts as using it.
  let lastUse = clock.now();
  let attended = false;
  let timer: Handle | null = null;
  let pointerInFrame = false;

  const visible = () => target.document.visibilityState === "visible";
  const remaining = () => lastUse + timeoutMs - clock.now();
  const frameFocused = () =>
    isEmbeddedFrame(target.document.activeElement) && target.document.hasFocus?.() === true;
  const inFrame = () => pointerInFrame || frameFocused();
  const read = () => visible() && (remaining() > 0 || inFrame());

  function publish(next: boolean): void {
    if (next === attended) return;
    attended = next;
    for (const listener of listeners) listener();
  }

  function clearDeadline(): void {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
  }

  function onDeadline(): void {
    timer = null;
    const left = remaining();
    if (left > 0) {
      timer = clock.setTimeout(onDeadline, left);
      return;
    }
    if (visible() && inFrame()) {
      // Check again after another period instead of stopping while a frame may be in use.
      lastUse = clock.now();
      timer = clock.setTimeout(onDeadline, timeoutMs);
      return;
    }
    publish(false);
  }

  function armDeadline(): void {
    if (timer === null) timer = clock.setTimeout(onDeadline, Math.max(0, remaining()));
  }

  function refresh(): void {
    if (listeners.size === 0) return;
    const next = read();
    if (next) armDeadline();
    else clearDeadline();
    publish(next);
  }

  // Input wakes the page even in a window without focus: pointing at a page on a second screen
  // is using it.
  function onUse(): void {
    lastUse = clock.now();
    refresh();
  }

  // Pointer input the page itself receives proves the pointer is not inside a frame, even when a
  // frame was removed under it and no pointerout arrived.
  function onPagePointer(event: Event): void {
    if (!isEmbeddedFrame(event.target)) pointerInFrame = false;
    onUse();
  }

  // Unlocking a phone or returning to a tab or installed web app shows the page, often without a
  // window focus event; a page restored from the back-forward cache fires `pageshow`. Both count
  // as use. A page that loads in a hidden tab also fires `pageshow`, so both read the visibility.
  function onVisibilityChange(): void {
    if (visible()) {
      onUse();
    } else {
      // Hiding the tab via keyboard or OS switch does not dispatch pointerout on an iframe.
      pointerInFrame = false;
      refresh();
    }
  }

  function onPointerOver(event: Event): void {
    if (!isEmbeddedFrame(event.target)) return;
    pointerInFrame = true;
    onUse();
  }

  function onPointerOut(event: Event): void {
    if (!isEmbeddedFrame(event.target)) return;
    pointerInFrame = false;
    onUse();
  }

  const doc = target.document;
  const visibilityTarget: Pick<EventTarget, "addEventListener" | "removeEventListener"> =
    doc.addEventListener && doc.removeEventListener
      ? {
          addEventListener: doc.addEventListener.bind(doc),
          removeEventListener: doc.removeEventListener.bind(doc),
        }
      : target;
  const handlerFor = (type: (typeof INPUT_EVENTS)[number]) =>
    type === "pointermove" || type === "pointerdown" ? onPagePointer : onUse;
  const options = { capture: true, passive: true } as const;
  for (const type of INPUT_EVENTS) target.addEventListener(type, handlerFor(type), options);
  target.addEventListener("pointerover", onPointerOver, options);
  target.addEventListener("pointerout", onPointerOut, options);
  target.addEventListener("focus", onUse);
  visibilityTarget.addEventListener("visibilitychange", onVisibilityChange);
  target.addEventListener("pageshow", onVisibilityChange);

  return {
    /** Detaches every page listener and the deadline; subscribers stop receiving changes. */
    dispose(): void {
      clearDeadline();
      listeners.clear();
      for (const type of INPUT_EVENTS) target.removeEventListener(type, handlerFor(type), options);
      target.removeEventListener("pointerover", onPointerOver, options);
      target.removeEventListener("pointerout", onPointerOut, options);
      target.removeEventListener("focus", onUse);
      visibilityTarget.removeEventListener("visibilitychange", onVisibilityChange);
      target.removeEventListener("pageshow", onVisibilityChange);
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (listeners.size === 1) {
        attended = read();
        if (attended) armDeadline();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) clearDeadline();
      };
    },
    isAttended(): boolean {
      return listeners.size > 0 ? attended : read();
    },
  };
}

type PageAttention = ReturnType<typeof createPageAttention>;

const INSTALLED = Symbol.for("vorteo.pageAttention");

/**
 * Creates the page's attention store and disposes any earlier one on the same page, so evaluating
 * this module again (Fast Refresh) never stacks a second set of page listeners.
 */
export function installPageAttention<Handle>(options: PageAttentionOptions<Handle>): PageAttention {
  const holder = options.target as AttentionTarget & { [INSTALLED]?: PageAttention };
  holder[INSTALLED]?.dispose();
  const attention = createPageAttention(options);
  holder[INSTALLED] = attention;
  return attention;
}

/**
 * Elapsed time comes from the monotonic clock, so correcting the system clock never stretches or
 * shortens the idle period.
 */
export const pageAttentionClock: AttentionClock<ReturnType<typeof setTimeout>> = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
};

const browserAttention =
  !PAGE_ATTENTION_IDLE_STOP || typeof window === "undefined" || typeof document === "undefined"
    ? null
    : installPageAttention({ target: window, clock: pageAttentionClock });

function subscribeNever(): () => void {
  return () => {};
}

/** False while the page is unattended; always true outside a browser or with the idle stop off. */
export function usePageAttended(): boolean {
  return useSyncExternalStore(
    browserAttention?.subscribe ?? subscribeNever,
    browserAttention?.isAttended ?? (() => true),
    () => true,
  );
}
