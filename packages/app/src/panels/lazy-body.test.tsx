/**
 * @vitest-environment jsdom
 */
import React, { Component, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { lazyPanelBody } from "./lazy-body";

function Loaded({ label }: { label: string }) {
  return <span data-testid="body">{label}</span>;
}

interface AppErrorScreenState {
  failed: boolean;
}

/** Stands in for the app's root error screen. */
class AppErrorScreen extends Component<{ children: ReactNode }, AppErrorScreenState> {
  state: AppErrorScreenState = { failed: false };

  static getDerivedStateFromError(): AppErrorScreenState {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <span data-testid="app-error" /> : this.props.children;
  }
}

function failingOnce() {
  return vi
    .fn<() => Promise<typeof Loaded>>()
    .mockRejectedValueOnce(new TypeError("Failed to fetch dynamically imported module"))
    .mockResolvedValue(Loaded);
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("lazyPanelBody", () => {
  it("keeps a failed download inside the panel and loads again on Retry", async () => {
    const load = failingOnce();
    const Body = lazyPanelBody({ load, fallback: null });

    render(
      <AppErrorScreen>
        <Body label="terminal" />
      </AppErrorScreen>,
    );
    await screen.findByTestId("panel-body-load-failed");
    fireEvent.click(screen.getByTestId("panel-body-load-retry"));

    expect((await screen.findByTestId("body")).textContent).toBe("terminal");
    expect(screen.queryByTestId("app-error")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("downloads again when the panel opens after a failure", async () => {
    const load = failingOnce();
    const Body = lazyPanelBody({ load, fallback: null });

    const closed = render(<Body label="first" />);
    await screen.findByTestId("panel-body-load-failed");
    closed.unmount();
    render(<Body label="reopened" />);

    expect((await screen.findByTestId("body")).textContent).toBe("reopened");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("leaves errors from the loaded body to the app's error screen", async () => {
    function Broken(): ReactNode {
      throw new Error("render failed");
    }
    const Body = lazyPanelBody({ load: async () => Broken, fallback: null });

    render(
      <AppErrorScreen>
        <Body />
      </AppErrorScreen>,
    );

    expect(await screen.findByTestId("app-error")).toBeTruthy();
    expect(screen.queryByTestId("panel-body-load-failed")).toBeNull();
  });
});
