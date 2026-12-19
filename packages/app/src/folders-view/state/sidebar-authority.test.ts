import { expect, it } from "vitest";
import { resolveSidebarAuthorityId } from "./sidebar-authority";

it("uses a remembered registered Host during discovery and drops it if it is removed", () => {
  expect(
    resolveSidebarAuthorityId({
      discovered: undefined,
      remembered: "host-b",
      registered: ["host-a", "host-b"],
    }),
  ).toBe("host-b");
  expect(
    resolveSidebarAuthorityId({
      discovered: undefined,
      remembered: "host-b",
      registered: ["host-a"],
    }),
  ).toBe("host-a");
  expect(
    resolveSidebarAuthorityId({
      discovered: "host-a",
      remembered: "host-b",
      registered: ["host-a", "host-b"],
    }),
  ).toBe("host-a");
});
