import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ComposerDock } from "@/composer/dock";
import { LaunchPickerCollapse } from "./launch-transition";

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

function mount(): { container: HTMLDivElement; render: (node: ReactNode) => void } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  return { container, render: (node) => act(() => root.render(node)) };
}

function picker(collapsed: boolean) {
  return (
    <LaunchPickerCollapse collapsed={collapsed} stackGap={16}>
      <Text>Environment Account Profile</Text>
    </LaunchPickerCollapse>
  );
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

const DRAFT_DOCK_FRAME_STYLE = { width: 390, height: 420 } as const;
const DRAFT_EMPTY_CONTENT_STYLE = { flex: 1 } as const;
const DRAFT_COMPOSER_STACK_STYLE = {
  width: "100%",
  flexShrink: 1,
  minHeight: 0,
  gap: 12,
} as const;
const DRAFT_IMPORT_PILL_STYLE = { height: 44 } as const;
const DRAFT_INLINE_PICKER_STYLE = {
  height: 340,
  maxHeight: "100%",
  flexShrink: 1,
  minHeight: 0,
} as const;
const DRAFT_MESSAGE_INPUT_STYLE = { height: 84, flexShrink: 0 } as const;

describe("LaunchPickerCollapse", () => {
  it("never renders a picker that starts collapsed mid-launch", () => {
    const { container, render } = mount();
    render(picker(true));
    expect(container.textContent).toBe("");
  });

  it("tucks the picker away after submit and restores it when creation fails", async () => {
    const { container, render } = mount();
    render(picker(false));
    expect(container.textContent).toContain("Environment Account Profile");

    render(picker(true));
    await vi.waitFor(() => expect(container.textContent).toBe(""), { timeout: 2000 });

    render(picker(false));
    expect(container.textContent).toContain("Environment Account Profile");
  });

  it("keeps the message composer inside short mobile viewports when the inline launch picker is expanded", async () => {
    await page.viewport(390, 520);
    const { container, render } = mount();
    // Simulate a mobile draft thread beneath a header + maintenance bar (~100px -> 420px dock).
    render(
      <View style={DRAFT_DOCK_FRAME_STYLE} testID="draft-dock-frame">
        <ComposerDock reserveConversationSpace={false}>
          <View style={DRAFT_EMPTY_CONTENT_STYLE} />
          <View style={DRAFT_COMPOSER_STACK_STYLE}>
            <View style={DRAFT_IMPORT_PILL_STYLE} testID="import-pill">
              <Text>Import session</Text>
            </View>
            <LaunchPickerCollapse collapsed={false} stackGap={16}>
              <View style={DRAFT_INLINE_PICKER_STYLE} testID="inline-profile-picker">
                <Text>Environment Account Profile</Text>
              </View>
            </LaunchPickerCollapse>
            <View style={DRAFT_MESSAGE_INPUT_STYLE} testID="draft-message-input">
              <Text>Message, @files, /commands</Text>
            </View>
          </View>
        </ComposerDock>
      </View>,
    );

    const frameRect = container
      .querySelector('[data-testid="draft-dock-frame"]')!
      .getBoundingClientRect();
    const inputRect = container
      .querySelector('[data-testid="draft-message-input"]')!
      .getBoundingClientRect();
    const pickerRect = container
      .querySelector('[data-testid="inline-profile-picker"]')!
      .getBoundingClientRect();

    expect(inputRect.height).toBeGreaterThanOrEqual(80);
    expect(inputRect.bottom).toBeLessThanOrEqual(frameRect.bottom + 1);
    expect(inputRect.top).toBeGreaterThanOrEqual(frameRect.top);
    expect(pickerRect.height).toBeLessThan(340);
  });
});
