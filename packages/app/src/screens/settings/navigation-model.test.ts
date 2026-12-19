import { expect, it } from "vitest";
import { sectionForPath, settingsLink, matchPanes } from "./navigation-model";
import { SETTINGS_SECTIONS, panesForSection } from "@/settings-catalog/catalog";
const context = {
  isDesktopApp: true,
  isWeb: true,
  isNative: false,
  hasHosts: true,
  hasInstallation: true,
  hardwareKeyboardPresent: true,
};
it("resolves old addresses and preserves precise row links", () => {
  expect(sectionForPath("/settings/hosts/example/host")).toBe("nodes");
  expect(sectionForPath("/settings/hosts/example/projects/proj-1")).toBe("projects");
  expect(sectionForPath("/settings/hosts/example/plugins/p1/s1")).toBe("tools");
  expect(sectionForPath("/settings/accounts")).toBe("accounts");
  expect(sectionForPath("/settings/providers")).toBe("accounts");
  expect(sectionForPath("/settings/appearance")).toBe("appearance");
  expect(sectionForPath("/settings/interface")).toBe("appearance");
  expect(sectionForPath("/settings/workers")).toBe("nodes");
  expect(sectionForPath("/settings/maintenance")).toBe("system");
  expect(settingsLink("appearance", "appearance.theme")).toBe(
    "/settings/appearance?setting=appearance.theme",
  );
});
it("finds moved panes by their row or section terms", () => {
  const sections = SETTINGS_SECTIONS.map((section) => ({
    id: section.id,
    label: section.label,
    panes: panesForSection(section.id, context),
  }));
  expect(matchPanes(sections, "terminal")).toContain("terminal.terminal");
  expect(matchPanes(sections, "System")).toContain("general.about");
  expect(matchPanes(sections, "Workers")).toContain("environments.environments");
  expect(matchPanes(sections, "Skills")).toContain("agents.skills");
  expect(matchPanes(sections, "Plugins")).toContain("plugins.plugins");
});
