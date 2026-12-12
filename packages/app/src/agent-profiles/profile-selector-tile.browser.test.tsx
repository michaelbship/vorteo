import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ProfileSelectorTile } from "./profile-selector-tile";

let container: HTMLDivElement;
let root: Root;

const styles = StyleSheet.create({
  host: {
    width: 320,
    padding: 16,
  },
  resetWrapper: {
    pointerEvents: "auto",
  },
});

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(800, 600);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ProfileSelectorTile browser hit testing", () => {
  it("selects the tile when clicking its label area and triggers nested reset independently", async () => {
    const onSelect = vi.fn();
    const onReset = vi.fn();
    const subtitle = (
      <>
        <Text>Resets in 2h</Text>
        <View style={styles.resetWrapper}>
          <PressHighlight
            accessibilityRole="button"
            accessibilityLabel="Reset credits"
            onPress={onReset}
            testID="provider-reset-codex"
          >
            <Text>1 reset</Text>
          </PressHighlight>
        </View>
      </>
    );

    act(() => {
      root.render(
        <View style={styles.host}>
          <ProfileSelectorTile
            label="E2E mock"
            singleLine
            subtitle={subtitle}
            onPress={onSelect}
            testID="preset-row-e2e-mock"
          />
        </View>,
      );
    });

    expect(container.querySelector("button button")).toBeNull();

    // Real pointer click on the tile center must pass through contentSlot to the sibling PressHighlight.
    await act(async () => {
      await userEvent.click(page.getByTestId("preset-row-e2e-mock"));
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onReset).not.toHaveBeenCalled();

    // Real pointer click on the nested reset button must fire only onReset.
    await act(async () => {
      await userEvent.click(page.getByTestId("provider-reset-codex"));
    });
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledTimes(1);

    // Selection border sits on the tile's accessible button so selection checks distinguish states.
    const tileButton = container.querySelector('[aria-label="E2E mock"]') as HTMLElement | null;
    expect(tileButton).not.toBeNull();
    expect(getComputedStyle(tileButton!).borderTopColor).toBe("rgba(0, 0, 0, 0)");

    act(() => {
      root.render(
        <View style={styles.host}>
          <ProfileSelectorTile
            label="E2E mock"
            singleLine
            selected
            subtitle={subtitle}
            onPress={onSelect}
            testID="preset-row-e2e-mock"
          />
        </View>,
      );
    });
    const selectedButton = container.querySelector('[aria-label="E2E mock"]') as HTMLElement | null;
    expect(selectedButton).not.toBeNull();
    expect(getComputedStyle(selectedButton!).borderTopColor).not.toBe("rgba(0, 0, 0, 0)");
  });
});
