import { describe, expect, it } from "vitest";
import { importedIconNames, missingIconNames } from "../../scripts/lucide-stub-names";

// The test stub for lucide-react-native must export every icon the app imports by name: in the
// browser project one missing name fails a whole test file before any test runs, with only
// "There was an error when mocking a module" or a bare SyntaxError to show for it.
describe("the lucide-react-native test stub", () => {
  it("exports every icon the app imports", () => {
    expect(importedIconNames().size).toBeGreaterThan(100);
    // To fix: node packages/app/scripts/lucide-stub-names.mjs --write
    expect(missingIconNames()).toEqual([]);
  });
});
