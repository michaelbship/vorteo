import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import type { PluginThemeOption } from "@/plugins/themes";
import { darkTheme, lightTheme } from "@/styles/theme";
import { ThemePreviewGrid } from "./theme-preview-grid";

const mocks = vi.hoisted(() => ({
  settings: { theme: "starship-dark" as string },
  updateSettings: vi.fn(async () => undefined),
  preview: vi.fn(),
  selectPluginTheme: vi.fn(async () => undefined),
  pluginThemes: [] as PluginThemeOption[],
  selectedPluginTheme: null as PluginThemeOption | null,
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: mocks.settings,
    updateSettings: mocks.updateSettings,
  }),
}));

vi.mock("@/appearance/provider", () => ({
  useThemePreviewActive: () => false,
  useThemePreview: () => mocks.preview,
  useContributedThemes: () => ({
    options: mocks.pluginThemes,
    selected: mocks.selectedPluginTheme,
    select: mocks.selectPluginTheme,
  }),
}));

vi.mock("./interface-zoom-control", () => ({
  InterfaceZoomControl: () => null,
}));

const STRATA_DARK: PluginThemeOption = {
  id: "strata/theme/dark",
  serverId: "host",
  name: "Strata Dark",
  swatch: "#1c1f1e",
  theme: darkTheme,
  contribution: {
    id: "dark",
    name: "Strata Dark",
    appearance: "dark",
    colors: {
      background: "#1c1f1e",
      foreground: "#fafafa",
      raised: "#141716",
      control: "#242726",
      border: "#2a2f2e",
      accent: "#20744a",
      mutedForeground: "#a1a5a4",
      ring: "#7ccba0",
      sidebar: "#141716",
      accentBright: "#35c264",
    },
    chrome: "docked",
    affordance: "hairline",
  },
};

const STRATA_LIGHT: PluginThemeOption = {
  id: "strata/theme/light",
  serverId: "host",
  name: "Strata Light",
  swatch: "#f6f6f7",
  theme: lightTheme,
  contribution: {
    id: "light",
    name: "Strata Light",
    appearance: "light",
    colors: {
      background: "#f6f6f7",
      foreground: "#1a1a1e",
      raised: "#eeeeef",
      control: "#ffffff",
      border: "#d9d9de",
      accent: "#20744a",
      mutedForeground: "#52525b",
      ring: "#20744a",
      sidebar: "#eeeeef",
      accentBright: "#299f51",
    },
    chrome: "docked",
    affordance: "hairline",
  },
};

describe("ThemePreviewGrid plugin theme pills", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("React", React);
    mocks.settings = { theme: "starship-dark" };
    mocks.pluginThemes = [STRATA_DARK, STRATA_LIGHT];
    mocks.selectedPluginTheme = null;
    mocks.updateSettings.mockClear();
    mocks.preview.mockClear();
    mocks.selectPluginTheme.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("offers the built-in and Strata themes in one row, each named by its title alone", async () => {
    container.style.width = "328px";
    flushSync(() => root.render(<ThemePreviewGrid compact />));
    const radios = Array.from(container.querySelectorAll<HTMLElement>('[role="radio"]'));
    expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "Starship",
      "Dark Star",
      "Ember",
      "Strata Dark",
      "Strata Light",
    ]);
    expect(new Set(radios.map((radio) => radio.getBoundingClientRect().top)).size).toBe(1);

    const pill = container.querySelector<HTMLElement>(
      '[data-testid="theme-preview-strata/theme/dark"]',
    );
    if (!pill) throw new Error("Plugin theme pill did not render");
    expect(pill.getAttribute("role")).toBe("radio");
    expect(pill.getAttribute("aria-checked")).toBe("false");

    await userEvent.click(pill);
    expect(mocks.selectPluginTheme).toHaveBeenCalledWith(STRATA_DARK);
  });
});
