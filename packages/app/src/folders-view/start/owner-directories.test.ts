import { expect, it } from "vitest";
import { hasOwnerDirectory } from "./owner-directories";

it("counts the owner's Spaces and Project roots, not Factory's or the system's", () => {
  const workspaces = [
    { workspaceDirectory: "/factory/run-12", factoryMembership: { projectId: "p" } },
    { workspaceDirectory: "/redwood/oak", projectRootPath: "/redwood" },
  ];
  const projects = [{ projectRootPath: "/cedar" }];
  expect(hasOwnerDirectory("/factory/run-12", workspaces, projects)).toBe(false);
  expect(hasOwnerDirectory("/redwood/oak", workspaces, projects)).toBe(true);
  expect(hasOwnerDirectory("/cedar", workspaces, projects)).toBe(true);
});
