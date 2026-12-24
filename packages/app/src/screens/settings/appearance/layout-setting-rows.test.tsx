/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { expect, it } from "vitest";
import {
  LayoutStartupSettingsProvider,
  LayoutSuggestionsProvider,
} from "@/layout-settings/use-layout-setting";
import type { LayoutSuggestions } from "@/layout-settings/registry";
import {
  APP_SETTINGS_KEY,
  APP_SETTINGS_QUERY_KEY,
  DEFAULT_CLIENT_SETTINGS,
  queueSettingsWrite,
} from "@/hooks/use-settings/storage";
import storage from "@/storage/app-storage";
import { LayoutSettingRows } from "./layout-setting-rows";

/**
 * Stores a choice for Home links beside another layout choice and a content width, presses the
 * row's Reset, and returns which Home links word is then shown as chosen.
 */
async function resetHomeLinks(
  stored: "rows" | "icons",
  wrap: (rows: ReactElement) => ReactElement,
): Promise<string | null> {
  const queryClient = new QueryClient();
  const previous = await storage.getItem(APP_SETTINGS_KEY);
  queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, {
    ...DEFAULT_CLIENT_SETTINGS,
    homeLinks: stored,
    sidebarRows: "mark",
    contentMaxWidth: 840,
  });
  try {
    const { getByTestId } = render(
      <QueryClientProvider client={queryClient}>{wrap(<LayoutSettingRows />)}</QueryClientProvider>,
    );
    fireEvent.click(getByTestId("layout-setting-homeLinks-reset"));
    // Only that row is handed back; the other layout choice and the content width are kept.
    await waitFor(() =>
      expect(queryClient.getQueryData(APP_SETTINGS_QUERY_KEY)).toMatchObject({
        homeLinks: null,
        sidebarRows: "mark",
        contentMaxWidth: 840,
      }),
    );
    const chosen = (["rows", "icons"] as const).find(
      (word) =>
        getByTestId(`layout-setting-homeLinks-${word}`).getAttribute("aria-checked") === "true",
    );
    return chosen ?? null;
  } finally {
    cleanup();
    queryClient.clear();
    await queueSettingsWrite(() => Promise.resolve());
    if (previous === null) await storage.removeItem(APP_SETTINGS_KEY);
    else await storage.setItem(APP_SETTINGS_KEY, previous);
  }
}

it("resets one layout row to the stock layout and keeps the other preferences", async () => {
  expect(await resetHomeLinks("icons", (rows) => rows)).toBe("rows");
});

const suggestions: LayoutSuggestions = { homeLinks: "icons" };

it("hands a reset row back to the selected theme's suggestion", async () => {
  const chosen = await resetHomeLinks("rows", (rows) => (
    <LayoutSuggestionsProvider value={suggestions}>{rows}</LayoutSuggestionsProvider>
  ));
  expect(chosen).toBe("icons");
});

const startupCopy = { ...DEFAULT_CLIENT_SETTINGS, homeLinks: "icons" as const };

it("draws this device's layout from the startup copy before the stored settings load", () => {
  // The query has no data yet, as on the first web frame after a reload; the appearance provider
  // already draws from the synchronous startup copy, and the row must show the same choice.
  const queryClient = new QueryClient();
  try {
    const { getByTestId } = render(
      <QueryClientProvider client={queryClient}>
        <LayoutStartupSettingsProvider value={startupCopy}>
          <LayoutSettingRows />
        </LayoutStartupSettingsProvider>
      </QueryClientProvider>,
    );
    expect(getByTestId("layout-setting-homeLinks-icons").getAttribute("aria-checked")).toBe("true");
  } finally {
    cleanup();
    queryClient.clear();
  }
});
