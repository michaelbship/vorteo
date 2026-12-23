/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dismissConsoleErrors,
  isBenignResizeObserverError,
  readConsoleErrors,
  startDevelopmentConsoleCapture,
  suppressBenignResizeObserverErrors,
} from "./console-errors";

describe("startDevelopmentConsoleCapture", () => {
  const originalConsoleError = console.error;
  const devWindow = window as Window & {
    vorteoConsoleErrors?: unknown;
    vorteoResizeObserverErrorGuard?: boolean;
  };

  beforeEach(() => {
    vi.stubGlobal("__DEV__", true);
    delete devWindow.vorteoConsoleErrors;
  });

  afterEach(() => {
    console.error = originalConsoleError;
    delete devWindow.vorteoConsoleErrors;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("records console.error and forwards uncaught window errors to the underlying console.error once", () => {
    const baseError = vi.fn();
    console.error = baseError;

    startDevelopmentConsoleCapture();

    console.error("Direct failure: %s", "boom");
    expect(readConsoleErrors()).toEqual(["Direct failure: boom"]);
    expect(baseError).toHaveBeenCalledTimes(1);

    const err = new Error("Uncaught failure");
    window.dispatchEvent(new ErrorEvent("error", { error: err, message: err.message }));
    expect(readConsoleErrors()).toHaveLength(2);
    expect(readConsoleErrors()[1]).toContain("Uncaught failure");
    expect(baseError).toHaveBeenCalledTimes(2);
    expect(baseError.mock.calls[1]?.[0]).toBe("[vorteo-dev-console:error]");
    expect(baseError.mock.calls[1]?.[1]).toBe(err);

    const rejection = new Event("unhandledrejection") as Event & { reason: unknown };
    rejection.reason = new TypeError("Unhandled promise failure");
    window.dispatchEvent(rejection);
    expect(readConsoleErrors()).toHaveLength(3);
    expect(readConsoleErrors()[2]).toContain("Unhandled promise failure");
    expect(baseError).toHaveBeenCalledTimes(3);
    expect(baseError.mock.calls[2]?.[0]).toBe("[vorteo-dev-console:unhandledrejection]");

    dismissConsoleErrors();
    expect(readConsoleErrors()).toEqual([]);
  });

  it("ignores benign browser ResizeObserver loop notifications while preserving real errors", () => {
    const baseError = vi.fn();
    console.error = baseError;

    expect(
      isBenignResizeObserverError({
        error: null,
        message: "ResizeObserver loop completed with undelivered notifications.",
      }),
    ).toBe(true);
    expect(
      isBenignResizeObserverError({
        error: null,
        message: "ResizeObserver loop limit exceeded",
      }),
    ).toBe(true);
    expect(
      isBenignResizeObserverError({
        error: new Error("ResizeObserver loop completed with undelivered notifications."),
        message: "ResizeObserver loop completed with undelivered notifications.",
      }),
    ).toBe(false);

    suppressBenignResizeObserverErrors();
    const downstreamErrorListener = vi.fn();
    window.addEventListener("error", downstreamErrorListener);
    startDevelopmentConsoleCapture();

    try {
      window.dispatchEvent(
        new ErrorEvent("error", {
          error: null,
          message: "ResizeObserver loop completed with undelivered notifications.",
        }),
      );
      window.dispatchEvent(
        new ErrorEvent("error", {
          error: null,
          message: "ResizeObserver loop limit exceeded",
        }),
      );
      expect(readConsoleErrors()).toEqual([]);
      expect(baseError).not.toHaveBeenCalled();
      expect(downstreamErrorListener).not.toHaveBeenCalled();

      const realError = new Error("ResizeObserver loop completed with undelivered notifications.");
      window.dispatchEvent(
        new ErrorEvent("error", {
          error: realError,
          message: realError.message,
        }),
      );
      expect(downstreamErrorListener).toHaveBeenCalledTimes(1);
      expect(readConsoleErrors()).toHaveLength(1);
      expect(readConsoleErrors()[0]).toContain("ResizeObserver loop");
      expect(baseError).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("error", downstreamErrorListener);
    }
  });
});
