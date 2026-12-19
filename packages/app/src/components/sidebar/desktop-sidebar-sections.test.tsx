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

function Draft() {
  const [value, set] = useState("original");
  setDraft = set;
  return <span data-testid="draft">{value}</span>;
}

function render(twoPanel: boolean) {
  act(() => {
    root.render(
      <DesktopSidebarSections twoPanel={twoPanel}>
        <span>toolbar</span>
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
  expect(container.textContent).toBe("toolbareditedfooter");
});
