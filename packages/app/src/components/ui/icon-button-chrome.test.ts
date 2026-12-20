import { describe, expect, it } from "vitest";
import { compactHeaderChromeScope } from "./icon-button-chrome";

describe("compact header buttons", () => {
  it("keeps the islands unless the theme docks its frame", () => {
    expect(compactHeaderChromeScope(false)).toBe("header-island");
    expect(compactHeaderChromeScope(true)).toBe("header-hairline");
  });
});
