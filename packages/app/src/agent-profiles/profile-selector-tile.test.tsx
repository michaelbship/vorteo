// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Pressable, Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/vorton-touch", () => ({
  useVortonTouch: () => false,
}));

import { ProfileSelectorTile } from "./profile-selector-tile";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ProfileSelectorTile", () => {
  it("keeps the tile press target separate from nested subtitle actions without nesting buttons", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onSelect = vi.fn();
    const onReset = vi.fn();
    const subtitle = (
      <>
        <Text>Resets in 2h</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Reset credits"
          onPress={onReset}
          testID="provider-reset-codex"
        >
          <Text>1 reset</Text>
        </Pressable>
      </>
    );

    act(() => {
      root.render(
        <ProfileSelectorTile
          label="Codex"
          subtitle={subtitle}
          onPress={onSelect}
          testID="preset-account-codex"
        />,
      );
    });

    const tile = container.querySelector('[data-testid="preset-account-codex"]');
    expect(tile).not.toBeNull();
    expect(tile?.textContent).toContain("Codex");
    expect(tile?.textContent).toContain("Resets in 2h");
    expect(container.querySelector("button button")).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();

    const tileButton = tile?.querySelector('[aria-label="Codex"]');
    const resetButton = tile?.querySelector('[data-testid="provider-reset-codex"]');
    expect(tileButton).not.toBeNull();
    expect(resetButton).not.toBeNull();

    act(() => {
      tileButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onReset).not.toHaveBeenCalled();

    act(() => {
      resetButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledTimes(1);

    errorSpy.mockRestore();
  });
});
