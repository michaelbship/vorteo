import { expect, it } from "vitest";
import { rollUpFolderStatus } from "./folder-status";

it("keeps a known urgent state when another thread has a state outside the status order", () => {
  expect(rollUpFolderStatus(["held-on-usage", "needs_input"])).toBe("needs_input");
});

it("folds states with the sidebar's one rule, so a working thread outranks one ready to review", () => {
  expect(rollUpFolderStatus(["attention", "running"])).toBe("running");
});
