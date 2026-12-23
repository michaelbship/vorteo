/**
 * @vitest-environment jsdom
 */
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.stubGlobal("React", React);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

import { DesktopSidebarSections } from "./desktop-sidebar-sections";

let root: Root;
let container: HTMLElement;
let setDraft: (value: string) => void = () => {};
let setMenu: (open: boolean) => void = () => {};

function Draft() {
  const [value, set] = useState("original");
  setDraft = set;
  return <span data-testid="draft">{value}</span>;
}

// Stands in for the toolbar's More menu, which a hovered theme preview must not close.
function Menu() {
  const [open, set] = useState(false);
  setMenu = set;
  return <span data-testid="menu">{open ? "open" : "closed"}</span>;
}

function render(twoPanel: boolean) {
  act(() => {
    root.render(
      <DesktopSidebarSections twoPanel={twoPanel}>
        <Menu />
        <Draft />
        <span>footer</span>
      </DesktopSidebarSections>,
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// A theme that arrives late, or is removed while selected, switches the frame under an open rename.
it("keeps the sidebar's state when the frame switches between docked and floating", () => {
  render(false);
  act(() => setDraft("edited"));
  render(true);
  expect(container.querySelector("[data-testid=draft]")?.textContent).toBe("edited");
  render(false);
  expect(container.querySelector("[data-testid=draft]")?.textContent).toBe("edited");
  expect(container.textContent).toBe("closededitedfooter");
});

// Previewing a floating theme from a docked one, from the toolbar's More menu, switches the frame
// under the open menu; the menu must stay open for the click.
it("keeps the toolbar's open menu when a preview switches the frame", () => {
  render(true);
  act(() => setMenu(true));
  render(false);
  expect(container.querySelector("[data-testid=menu]")?.textContent).toBe("open");
  render(true);
  expect(container.querySelector("[data-testid=menu]")?.textContent).toBe("open");
});
