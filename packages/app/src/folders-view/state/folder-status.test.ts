import { expect, it } from "vitest";
import { rollUpFolderStatus } from "./folder-status";

it("keeps a known urgent state when another thread has a state outside the status order", () => {
  expect(rollUpFolderStatus(["held-on-usage", "needs_input"])).toBe("needs_input");
});
