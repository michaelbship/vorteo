import { describe, expect, it } from "vitest";
import { sidebarToolbarFit } from "./sidebar-toolbar-fit";

describe("sidebarToolbarFit", () => {
  it("shows every button once six fit with a gap between the groups", () => {
    // Collapse, Search, Schedules, History, Settings and More at 44px plus the 8px gap.
    expect(sidebarToolbarFit({ availableWidth: 272 })).toBe(3);
    expect(sidebarToolbarFit({ availableWidth: 330 })).toBe(3);
  });

  it("moves buttons into the menu only when they would overlap", () => {
    expect(sidebarToolbarFit({ availableWidth: 271 })).toBe(2);
    expect(sidebarToolbarFit({ availableWidth: 228 })).toBe(2);
    expect(sidebarToolbarFit({ availableWidth: 227 })).toBe(1);
    expect(sidebarToolbarFit({ availableWidth: 184 })).toBe(1);
    expect(sidebarToolbarFit({ availableWidth: 183 })).toBe(0);
  });

  it("moves additional buttons into the menu when the theme uses larger controls", () => {
    expect(sidebarToolbarFit({ availableWidth: 272, buttonSize: 48 })).toBe(2);
  });

  it("never reports a negative count or more than the optional buttons", () => {
    expect(sidebarToolbarFit({ availableWidth: 0 })).toBe(0);
    expect(sidebarToolbarFit({ availableWidth: 2000 })).toBe(3);
    expect(sidebarToolbarFit({ availableWidth: Infinity })).toBe(3);
  });
});
