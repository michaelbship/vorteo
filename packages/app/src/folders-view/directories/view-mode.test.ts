import { describe, expect, it } from "vitest";

import { readSidebarViewMode } from "./view-mode";

describe("readSidebarViewMode", () => {
  it("reads the exact directory value as By directory", () => {
    expect(readSidebarViewMode("directory")).toBe("directory");
  });

  it.each([undefined, "", "status", "Directory"])("reads %s as the folder view", (value) => {
    expect(readSidebarViewMode(value)).toBe("folders");
  });
});
