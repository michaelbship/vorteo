import { describe, expect, it } from "vitest";
import {
  resolveSidebarToolbarBesideWindow,
  sidebarToolbarFit,
  sidebarToolbarFixedControlsFit,
} from "./sidebar-toolbar-fit";

describe("sidebarToolbarFit", () => {
  it("shows every button once six fit with a gap between the groups", () => {
    // Collapse, Search, Schedules, History, Settings and More at 44px plus the 8px gap.
    expect(sidebarToolbarFit(272)).toBe(3);
    expect(sidebarToolbarFit(330)).toBe(3);
  });

  it("moves buttons into the menu only when they would overlap", () => {
    expect(sidebarToolbarFit(271)).toBe(2);
    expect(sidebarToolbarFit(228)).toBe(2);
    expect(sidebarToolbarFit(227)).toBe(1);
    expect(sidebarToolbarFit(184)).toBe(1);
    expect(sidebarToolbarFit(183)).toBe(0);
  });

  it("never reports a negative count or more than the optional buttons", () => {
    expect(sidebarToolbarFit(0)).toBe(0);
    expect(sidebarToolbarFit(2000)).toBe(3);
    expect(sidebarToolbarFit(Infinity)).toBe(3);
  });
});

describe("sidebarToolbarFixedControlsFit", () => {
  it("reports when collapse, search and the menu no longer fit side by side", () => {
    expect(sidebarToolbarFixedControlsFit(140)).toBe(true);
    expect(sidebarToolbarFixedControlsFit(139)).toBe(false);
  });
});

describe("resolveSidebarToolbarBesideWindow", () => {
  it("places the toolbar beside the traffic lights only when its measured width leaves room", () => {
    // 80 browser pixels of traffic lights at 150% interface zoom are 54 layout pixels. A sidebar
    // measured at 180 pixels then has 126 left, too few for its three fixed buttons.
    expect(resolveSidebarToolbarBesideWindow({ toolbarWidth: 180, windowInset: 54 })).toBeNull();
    expect(resolveSidebarToolbarBesideWindow({ toolbarWidth: 240, windowInset: 54 })).toEqual({
      inset: 54,
      fit: 1,
    });
    // Not measured yet, or no window buttons in that corner: keep the reserved row.
    expect(resolveSidebarToolbarBesideWindow({ toolbarWidth: null, windowInset: 54 })).toBeNull();
    expect(resolveSidebarToolbarBesideWindow({ toolbarWidth: 240, windowInset: 0 })).toBeNull();
  });
});
