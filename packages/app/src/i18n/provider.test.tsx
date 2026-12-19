/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_SETTINGS_KEY } from "@/hooks/use-settings/keys";

// The settings query has not resolved on the first render of every web start.
const settings = vi.hoisted(() => ({ language: "system", isLoading: true }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { language: settings.language },
    isLoading: settings.isLoading,
  }),
}));

function startBrowser(input: { saved: string | null; languages: string[] }) {
  localStorage.clear();
  if (input.saved !== null) {
    localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ language: input.saved }));
  }
  Object.defineProperty(window.navigator, "languages", {
    configurable: true,
    value: input.languages,
  });
}

// A fresh i18n instance per case: its startup download reads storage when the module loads.
async function loadProvider() {
  vi.resetModules();
  const { I18nProvider } = await import("./provider");
  const { i18n } = await import("./i18next");
  return { I18nProvider, i18n };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  settings.language = "system";
  settings.isLoading = true;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("I18nProvider on web", () => {
  it.each([
    { start: "English saved on a Japanese browser", saved: "en", languages: ["ja-JP"] },
    { start: "the system language on an English browser", saved: "system", languages: ["en-US"] },
    { start: "nothing saved on an English browser", saved: null, languages: ["en-US"] },
  ])("renders the app on the first pass with $start", async ({ saved, languages }) => {
    startBrowser({ saved, languages });
    const { I18nProvider, i18n } = await loadProvider();
    const changeLanguage = vi.spyOn(i18n, "changeLanguage");

    render(
      <I18nProvider>
        <span data-testid="app" />
      </I18nProvider>,
    );

    expect(screen.getByTestId("app")).toBeTruthy();
    expect(i18n.language).toBe("en");
    expect(changeLanguage).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(Object.keys(i18n.store.data)).toEqual(["en"]);
  });

  it("never paints English before a saved language that downloads", async () => {
    startBrowser({ saved: "fr", languages: ["en-US"] });
    const { I18nProvider, i18n } = await loadProvider();
    const painted: string[] = [];
    function App() {
      painted.push(i18n.language);
      return <span data-testid="app">{i18n.t("common.actions.cancel")}</span>;
    }

    render(
      <I18nProvider>
        <App />
      </I18nProvider>,
    );

    expect((await screen.findByTestId("app")).textContent).toBe("Annuler");
    expect(painted.length).toBeGreaterThan(0);
    expect(painted.every((language) => language === "fr")).toBe(true);
  });

  it("shows the app in English when the language has not arrived after 1.5 s", async () => {
    startBrowser({ saved: "fr", languages: ["en-US"] });
    const { I18nProvider, i18n } = await loadProvider();
    vi.spyOn(i18n, "changeLanguage").mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers();

    render(
      <I18nProvider>
        <span data-testid="app" />
      </I18nProvider>,
    );
    expect(screen.queryByTestId("app")).toBeNull();

    act(() => vi.advanceTimersByTime(1499));
    expect(screen.queryByTestId("app")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByTestId("app")).toBeTruthy();
    expect(i18n.language).toBe("en");
  });
});
