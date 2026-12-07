import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { Pressable, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  SidebarWorkspaceMenuReveal,
  SidebarWorkspaceTrailingActionSlot,
} from "./workspace-menu-reveal";

// A mouse layout, whatever the test window's size.
vi.mock("@/vorton-touch", () => ({ useVortonTouch: () => false }));

const rowStyle = { width: 240, flexDirection: "row", justifyContent: "flex-end" } as const;
const markStyle = { width: 20, height: 20 } as const;
const menuStyle = { width: 24, height: 24 } as const;

describe("a workspace row's menu button", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    // App sources compile against the classic JSX runtime, which expects React on the global.
    vi.stubGlobal("React", React);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("leaves the mark beside it within reach of the pointer", async () => {
    const pressMark = vi.fn();
    const pressMenu = vi.fn();
    // `pinned` shows the menu button as a hovered row does, without a real pointer on the row.
    flushSync(() =>
      root.render(
        <View style={rowStyle}>
          <SidebarWorkspaceTrailingActionSlot>
            <Pressable testID="mark" style={markStyle} onPress={pressMark} />
            <SidebarWorkspaceMenuReveal visible pinned backdrop="surfaceSidebar">
              <Pressable testID="menu" style={menuStyle} onPress={pressMenu} />
            </SidebarWorkspaceMenuReveal>
          </SidebarWorkspaceTrailingActionSlot>
        </View>,
      ),
    );

    // Each control takes a press at its own center: the menu button does not lie over the mark.
    await userEvent.click(page.getByTestId("mark"), { timeout: 2000 });
    expect(pressMark).toHaveBeenCalledTimes(1);
    expect(pressMenu).not.toHaveBeenCalled();
    await userEvent.click(page.getByTestId("menu"), { timeout: 2000 });
    expect(pressMenu).toHaveBeenCalledTimes(1);
  });
});
