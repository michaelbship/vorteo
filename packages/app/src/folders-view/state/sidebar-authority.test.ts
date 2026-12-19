import { expect, it } from "vitest";
import { sidebarStructure } from "@/folders-view/model/structure";
import { resolveSidebarAuthorityAnswer, resolveSidebarAuthorityId } from "./sidebar-authority";

it("ends loading when the sidebar Host fails its first connection", () => {
  const input = { demo: false, remembered: undefined };
  const unresolved = { noHost: false, serverInfo: undefined };
  const waiting = resolveSidebarAuthorityAnswer({ ...unresolved, connectionFailed: false });
  const unreachable = resolveSidebarAuthorityAnswer({ ...unresolved, connectionFailed: true });

  expect(sidebarStructure({ ...input, authority: waiting })).toBe("loading");
  expect(sidebarStructure({ ...input, authority: unreachable })).toBe("today");
  expect(sidebarStructure({ ...input, authority: unreachable, remembered: true })).toBe("folders");
});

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
