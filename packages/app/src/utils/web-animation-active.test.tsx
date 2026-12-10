// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { SyncedLoader } from "@/components/synced-loader.web";
import { LoadingSpinner } from "@/components/ui/loading-spinner.web";
import { useWebAnimationActive } from "@/utils/web-animation-active";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function StateProbe() {
  const active = useWebAnimationActive();
  return <span data-testid="state">{String(active)}</span>;
}

function Harness({ panelActive = true }: { panelActive?: boolean }) {
  return (
    <RetainedPanelActivity active={panelActive}>
      <StateProbe />
    </RetainedPanelActivity>
  );
}

describe("useWebAnimationActive and web compositor loaders", () => {
  let container: HTMLDivElement;
  let root: Root;
  let reducedMotion = false;
  let mediaListeners = new Set<() => void>();
  let animateSpy: ReturnType<typeof vi.fn>;
  let cancelSpy: ReturnType<typeof vi.fn>;
  let originalAnimate: typeof HTMLElement.prototype.animate | undefined;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    reducedMotion = false;
    mediaListeners = new Set();
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        get matches() {
          return reducedMotion;
        },
        addEventListener: (_event: string, listener: () => void) => {
          mediaListeners.add(listener);
        },
        removeEventListener: (_event: string, listener: () => void) => {
          mediaListeners.delete(listener);
        },
      })),
    });

    originalAnimate = HTMLElement.prototype.animate;
    cancelSpy = vi.fn();
    animateSpy = vi.fn(() => ({
      startTime: null as number | null,
      cancel: cancelSpy,
    }));
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      writable: true,
      value: animateSpy,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    if (originalAnimate === undefined) {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    } else {
      Object.defineProperty(HTMLElement.prototype, "animate", {
        configurable: true,
        writable: true,
        value: originalAnimate,
      });
    }
  });

  it("tracks panel activity, document visibility, and reduced motion", () => {
    act(() => {
      root.render(<Harness panelActive />);
    });
    expect(container.textContent).toBe("true");

    act(() => {
      root.render(<Harness panelActive={false} />);
    });
    expect(container.textContent).toBe("false");

    act(() => {
      root.render(<Harness panelActive />);
    });
    expect(container.textContent).toBe("true");

    act(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(container.textContent).toBe("false");

    act(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(container.textContent).toBe("true");

    act(() => {
      reducedMotion = true;
      for (const listener of mediaListeners) listener();
    });
    expect(container.textContent).toBe("false");
  });

  it("drives LoadingSpinner via Web Animations API and cancels when hidden", () => {
    act(() => {
      root.render(
        <RetainedPanelActivity active>
          <LoadingSpinner color="#fff" size="small" />
        </RetainedPanelActivity>,
      );
    });
    expect(animateSpy).toHaveBeenCalledTimes(1);
    expect(cancelSpy).not.toHaveBeenCalled();

    act(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it("drives all 9 SyncedLoader dots via Web Animations API without requestAnimationFrame", () => {
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    try {
      act(() => {
        root.render(
          <RetainedPanelActivity active>
            <SyncedLoader size={14} color="#fff" />
          </RetainedPanelActivity>,
        );
      });
      expect(animateSpy).toHaveBeenCalledTimes(9);
      expect(rafSpy).not.toHaveBeenCalled();

      act(() => {
        root.render(
          <RetainedPanelActivity active={false}>
            <SyncedLoader size={14} color="#fff" />
          </RetainedPanelActivity>,
        );
      });
      expect(cancelSpy).toHaveBeenCalledTimes(9);
    } finally {
      rafSpy.mockRestore();
    }
  });
});
