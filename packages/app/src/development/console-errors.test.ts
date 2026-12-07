/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dismissConsoleErrors,
  readConsoleErrors,
  startDevelopmentConsoleCapture,
} from "./console-errors";

describe("startDevelopmentConsoleCapture", () => {
  const originalConsoleError = console.error;
  const devWindow = window as Window & { vorteoConsoleErrors?: unknown };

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
});
