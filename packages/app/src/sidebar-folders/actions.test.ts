import { beforeEach, describe, expect, test } from "vitest";
import { emptySidebarState } from "@getpaseo/protocol/sidebar-state";
import { applyLocalSidebar, readLocalSidebar } from "@/sidebar-state/local";
import { placeCreatedWorkspaceInFolder, placeSidebarEntry } from "./actions";

beforeEach(() => applyLocalSidebar(emptySidebarState()));

describe("placing current sidebar items", () => {
  test("files the created workspace in the requested project folder", () => {
    const scope = { kind: "project" as const, projectKey: "project" };
    applyLocalSidebar({
      ...emptySidebarState(),
      sidebarFolders: {
        parent: {
          id: "parent",
          name: "Parent",
          scope,
          parentId: null,
          createdAt: new Date().toISOString(),
        },
        child: {
          id: "child",
          name: "Child",
          scope,
          parentId: "parent",
          createdAt: new Date().toISOString(),
        },
      },
    });
    placeCreatedWorkspaceInFolder({
      projectKey: "project",
      folderId: "child",
      workspaceKey: "host:new",
    });
    placeCreatedWorkspaceInFolder({
      projectKey: "other",
      folderId: "child",
      workspaceKey: "host:other",
    });
    placeCreatedWorkspaceInFolder({
      projectKey: "project",
      folderId: "deleted",
      workspaceKey: "host:deleted",
    });
    expect(readLocalSidebar().itemFolder).toEqual({ "host:new": "child" });
  });

  test("reorders newly listed workspaces before a saved order exists", () => {
    placeSidebarEntry({
      scope: { kind: "project", projectKey: "project" },
      entry: "first",
      targetFolderId: null,
      before: null,
      after: "second",
      keys: ["first", "second"],
    });
    expect(readLocalSidebar().workspaceOrderByProject.project).toEqual(["second", "first"]);
  });

  test("keeps stored siblings hidden by a filter when placing newly listed items", () => {
    applyLocalSidebar({
      ...emptySidebarState(),
      workspaceOrderByProject: { project: ["hidden", "first"] },
    });
    placeSidebarEntry({
      scope: { kind: "project", projectKey: "project" },
      entry: "first",
      targetFolderId: null,
      before: null,
      after: "second",
      keys: ["first", "second"],
    });
    expect(readLocalSidebar().workspaceOrderByProject.project).toEqual([
      "hidden",
      "second",
      "first",
    ]);
  });
});
