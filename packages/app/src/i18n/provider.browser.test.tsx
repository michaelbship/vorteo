import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance, type i18n as I18n } from "i18next";
import { afterEach, expect, it, vi } from "vitest";
import { FIRST_LANGUAGE_WAIT_MS, LanguageGate } from "./provider";
import type { SupportedLocale } from "./locales";

type ReadCallback = (error: null, resources: Record<string, string>) => void;

/** An i18next instance whose French download waits until the test releases it. */
async function startI18n(): Promise<{
  instance: I18n;
  releaseFrench: () => void;
  reads: string[];
}> {
  const reads: string[] = [];
  let pendingFrench: ReadCallback | undefined;
  const instance = createInstance();
  await instance
    .use({
      type: "backend",
      init() {},
      read(language: string, _namespace: string, callback: ReadCallback) {
        reads.push(language);
        if (language === "fr") pendingFrench = callback;
        else callback(null, { label: "English" });
      },
    })
    .init({
      lng: "en",
      fallbackLng: "en",
      partialBundledLanguages: true,
      resources: { en: { translation: { label: "English" } } },
    });
  return {
    instance,
    reads,
    releaseFrench: () => pendingFrench?.(null, { label: "Français" }),
  };
}

let root: Root | undefined;
let host: HTMLElement | undefined;

function mount(instance: I18n, locale: SupportedLocale, onPaint: (language: string) => void) {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  function App() {
    onPaint(instance.language);
    return <span data-testid="app" />;
  }
  act(() =>
    root?.render(
      <LanguageGate instance={instance} locale={locale}>
        <App />
      </LanguageGate>,
    ),
  );
}

function appShown(): boolean {
  return host?.querySelector('[data-testid="app"]') !== null;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("renders English on the first pass without downloading anything", async () => {
  const { instance, reads } = await startI18n();
  const painted: string[] = [];
  mount(instance, "en", (language) => painted.push(language));
  expect(appShown()).toBe(true);
  expect(painted).toEqual(["en"]);
  expect(reads).toEqual([]);
});

it("never paints English before a chosen language that downloads", async () => {
  const { instance, releaseFrench } = await startI18n();
  const painted: string[] = [];
  mount(instance, "fr", (language) => painted.push(language));
  expect(appShown()).toBe(false);

  await act(async () => {
    releaseFrench();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(appShown()).toBe(true);
  expect(painted.length).toBeGreaterThan(0);
  expect(painted.every((language) => language === "fr")).toBe(true);
});

it("shows the app in English when the language has not arrived in time", async () => {
  const { instance } = await startI18n();
  vi.useFakeTimers();
  mount(instance, "fr", () => {});
  expect(appShown()).toBe(false);

  act(() => vi.advanceTimersByTime(FIRST_LANGUAGE_WAIT_MS - 1));
  expect(appShown()).toBe(false);
  act(() => vi.advanceTimersByTime(1));
  expect(appShown()).toBe(true);
  expect(instance.language).toBe("en");
});
