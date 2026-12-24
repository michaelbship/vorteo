import React, { act, useContext } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { SidebarInsetContext } from "./sidebar-separator";

const mockInset = vi.hoisted(() => ({ value: 4 }));

vi.mock("@/styles/sidebar-spacing", () => ({
  useSidebarSpacing: () => ({
    inset: mockInset.value,
    headerHeight: 48,
    pageHeaderHeight: 60,
    onLayout: () => {},
    setCompact: () => {},
  }),
}));
vi.mock("@/demo/controls", () => ({ DemoControls: () => null }));
vi.mock("@/plugins/sidebar-items", () => ({ PluginSidebarItem: () => null }));
vi.mock("@/sidebar-nav/use-sidebar-nav-items", () => ({
  useSidebarNavItems: () => ({ items: [] }),
}));
vi.mock("./status-rows", () => ({
  SidebarStatusRows: ({ children }: { children?: React.ReactNode }) => {
    const inset = useContext(SidebarInsetContext);
    return (
      <div data-testid="observed-inset" data-inset={String(inset)}>
        {children}
      </div>
    );
  },
}));
vi.mock("@/components/sidebar-identity-footer", () => ({
  SidebarIdentityFooter: () => <div data-testid="mock-identity-footer">VortLab</div>,
}));

import { SidebarBottomFooter } from "./sidebar-bottom-footer";

describe("SidebarBottomFooter", () => {
  it("provides the same inset context and draws no horizontal rules even when scrolling content sits above", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      // Unpadded sidebar container (like SettingsSidebar): SidebarBottomFooter supplies the inset.
      act(() => root.render(<SidebarBottomFooter topScrollRule={false} />));
      expect(container.querySelector('[data-testid="sidebar-footer-top-rule"]')).toBeNull();
      expect(
        container.querySelector('[data-testid="observed-inset"]')?.getAttribute("data-inset"),
      ).toBe("4");
      expect(container.querySelector('[data-testid="mock-identity-footer"]')).not.toBeNull();

      // Overflowing list above: scroll gradients replace horizontal rules, so no top rule renders.
      act(() => root.render(<SidebarBottomFooter topScrollRule />));
      expect(container.querySelector('[data-testid="sidebar-footer-top-rule"]')).toBeNull();

      // Already-padded sidebar container (like LeftSidebar): keeps the same effective inset without double-padding.
      act(() =>
        root.render(
          <SidebarInsetContext.Provider value={4}>
            <SidebarBottomFooter topScrollRule={false} />
          </SidebarInsetContext.Provider>,
        ),
      );
      expect(container.querySelector('[data-testid="sidebar-footer-top-rule"]')).toBeNull();
      expect(
        container.querySelector('[data-testid="observed-inset"]')?.getAttribute("data-inset"),
      ).toBe("4");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
