/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Text } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import * as layout from "@/constants/layout";
import { AdaptiveModalSheet, SheetBottomInset } from "./adaptive-modal-sheet";
import { defaultDialogAction } from "@/keyboard/internal/overlay-registration.web";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const GUIDE_HEADER = { title: "Set up Vorteo" };
const SUBTITLE_HEADER = { title: "Preview artifact", subtitle: "Version 1 · Slides" };
const SCREEN_INSETS = { top: 24, right: 0, bottom: 34, left: 0 };

function BottomInsetProbe() {
  return <Text testID="content-bottom-inset">{String(useSafeAreaInsets().bottom)}</Text>;
}

describe("SheetBottomInset", () => {
  it("pads the bottom inset once and leaves none for its content", () => {
    render(
      <SafeAreaInsetsContext.Provider value={SCREEN_INSETS}>
        <SheetBottomInset testID="sheet-body">
          <BottomInsetProbe />
        </SheetBottomInset>
      </SafeAreaInsetsContext.Provider>,
    );

    expect(screen.getByTestId("sheet-body").style.paddingBottom).toBe("34px");
    // Content that pads the inset itself, like the composer dock, must not pad it again.
    expect(screen.getByTestId("content-bottom-inset").textContent).toBe("0");
  });
});

it("names the setup dialog without changing its close or reopen behavior", async () => {
  await i18n.changeLanguage("en");
  vi.spyOn(layout, "useIsCompactFormFactor").mockReturnValue(false);
  const close = vi.fn();
  function sheet(visible: boolean) {
    return (
      <SafeAreaInsetsContext.Provider value={SCREEN_INSETS}>
        <AdaptiveModalSheet
          visible={visible}
          onClose={close}
          header={GUIDE_HEADER}
          accessibilityLabel="Set up Vorteo"
        >
          <Text>Guide content</Text>
        </AdaptiveModalSheet>
      </SafeAreaInsetsContext.Provider>
    );
  }
  const view = render(sheet(true));
  expect(screen.getByRole("dialog", { name: "Set up Vorteo" }).textContent).toContain(
    "Guide content",
  );
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(close).toHaveBeenCalledTimes(1);
  view.rerender(sheet(false));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Set up Vorteo" })).toBeNull());
  view.rerender(sheet(true));
  expect(screen.getByRole("dialog", { name: "Set up Vorteo" }).textContent).toContain(
    "Guide content",
  );
  view.unmount();
});

it("wraps string header subtitles in Text without DOM text-node warnings", async () => {
  await i18n.changeLanguage("en");
  vi.spyOn(layout, "useIsCompactFormFactor").mockReturnValue(false);
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const view = render(
    <SafeAreaInsetsContext.Provider value={SCREEN_INSETS}>
      <AdaptiveModalSheet
        visible
        onClose={vi.fn()}
        header={SUBTITLE_HEADER}
        accessibilityLabel="Preview artifact"
      >
        <Text>Artifact body</Text>
      </AdaptiveModalSheet>
    </SafeAreaInsetsContext.Provider>,
  );
  expect(screen.getByText("Version 1 · Slides")).toBeTruthy();
  expect(errorSpy).not.toHaveBeenCalled();
  view.unmount();
});

it("gives a dialog's opening focus to its confirming action unless it has a field", () => {
  const scope = document.createElement("div");
  scope.innerHTML = `
    <button id="close"></button>
    <div data-action-footer="true">
      <div data-action-footer-leading="true"><button id="cancel"></button></div>
      <button id="busy" aria-disabled="true"></button>
      <button id="confirm"></button>
    </div>`;
  const focusable = Array.from(scope.querySelectorAll<HTMLElement>("button"));
  // Enter confirms: not the header's close button, Cancel, or an action that is unavailable.
  expect(defaultDialogAction(scope, focusable)?.id).toBe("confirm");
  const cancel = scope.querySelector("#cancel")!;
  cancel.setAttribute("data-dialog-initial-focus", "true");
  expect(defaultDialogAction(scope, focusable)).toBe(cancel);
  cancel.removeAttribute("data-dialog-initial-focus");
  // A dialog the owner types into keeps its first focus, so Enter cannot confirm by surprise.
  scope.append(document.createElement("textarea"));
  expect(defaultDialogAction(scope, focusable)).toBeNull();
});
