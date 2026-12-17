import { beforeEach, describe, expect, test } from "vitest";
import { emptySidebarState } from "@getpaseo/protocol/sidebar-state";
import { applyLocalSidebar, readLocalSidebar } from "@/sidebar-state/local";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { placeCreatedWorkspaceInFolder, placeSidebarEntry, reorderSidebarRows } from "./actions";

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

  test("a native drag includes rows that have no saved position yet", () => {
    useSidebarViewStore.getState().setWorkspaceSort("created");
    const keys = ["first", "second"];
    reorderSidebarRows({
      scope: { kind: "project", projectKey: "project" },
      movedKey: "second",
      keys,
      useDisplayOrder: true,
      rows: ["second", "first"].map((key) => ({
        kind: "item",
        key,
        item: key,
        depth: 0,
        folderId: null,
      })),
    });
    expect(readLocalSidebar().workspaceOrderByProject.project).toEqual(["second", "first"]);
    expect(useSidebarViewStore.getState().workspaceSort).toBe("manual");
  });

  test("a drop in Last prompt keeps the displayed order around hidden siblings", () => {
    useSidebarViewStore.getState().setWorkspaceSort("lastPrompt");
    applyLocalSidebar({
      ...emptySidebarState(),
      workspaceOrderByProject: { project: ["third", "hidden", "second", "first"] },
    });
    const keys = ["first", "second", "third"];
    placeSidebarEntry({
      scope: { kind: "project", projectKey: "project" },
      entry: "third",
      targetFolderId: null,
      before: "second",
      after: null,
      keys,
      useDisplayOrder: true,
    });
    expect(useSidebarViewStore.getState().workspaceSort).toBe("manual");
    expect(readLocalSidebar().workspaceOrderByProject.project).toEqual([
      "first",
      "hidden",
      "third",
      "second",
    ]);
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
