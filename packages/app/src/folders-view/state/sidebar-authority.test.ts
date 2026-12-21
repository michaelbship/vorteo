import { expect, it } from "vitest";
import { sidebarStructure } from "@/folders-view/model/structure";
import { resolveSidebarAuthorityAnswer, resolveSidebarAuthorityId } from "./sidebar-authority";
import { everyUnansweredHostFailed } from "./use-sidebar-structure";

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

it("H7: with no Host chosen yet, start-up ends once every Host that has not answered has failed", () => {
  // Host A is unreachable; Host B answered (without the sidebar's state).
  expect(everyUnansweredHostFailed([false, true], ["offline", "online"])).toBe(true);
  // Host A is still connecting: keep waiting.
  expect(everyUnansweredHostFailed([false, true], ["connecting", "online"])).toBe(false);
  // Every Host answered: nothing is waited on here; the answers decide.
  expect(everyUnansweredHostFailed([true, true], ["online", "online"])).toBe(false);
});
