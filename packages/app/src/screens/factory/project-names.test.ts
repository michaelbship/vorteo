import { describe, expect, it } from "vitest";
import type { ProjectDescriptor, WorkspaceDescriptor } from "@/stores/session-store";
import {
  createProjectNameLookupSelector,
  hostProjectName,
  type ProjectNameSources,
} from "./project-names";

function workspace(id: string, projectId: string, projectDisplayName: string): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id,
    projectId,
    projectDisplayName,
    projectRootPath: `/repo/${projectId}`,
    workspaceDirectory: `/repo/${projectId}/${id}`,
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function project(projectId: string, projectDisplayName: string): ProjectDescriptor {
  return {
    projectId,
    projectDisplayName,
    projectCustomName: null,
    projectRootPath: `/repo/${projectId}`,
    projectKind: "git",
  };
}

function host(
  workspaces: WorkspaceDescriptor[],
  projects: ProjectDescriptor[] = [],
): ProjectNameSources {
  return {
    workspaces: new Map(workspaces.map((entry) => [entry.id, entry])),
    projects: new Map(projects.map((entry) => [entry.projectId, entry])),
  };
}

describe("createProjectNameLookupSelector", () => {
  // Factory cards subscribed to the whole sessions object, so every chat write handed them a
  // new lookup and rebuilt every entry. Only a change to a name's sources may do that.
  it("keeps one lookup across chat writes and replaces it when a name source changes", () => {
    const select = createProjectNameLookupSelector();
    const a = host(
      [workspace("ws-1", "shared", "First match"), workspace("ws-2", "shared", "Later match")],
      [project("empty", "Stored name")],
    );
    const b = host([workspace("ws-9", "shared", "Other host")]);
    const names = select({ a, b });

    // The same project id names different projects on two hosts.
    expect(names("a", "shared")).toBe("First match");
    expect(names("b", "shared")).toBe("Other host");
    // A project without workspaces falls back to its stored name; an unknown one has none.
    expect(names("a", "empty")).toBe("Stored name");
    expect(names("a", "missing")).toBeUndefined();
    expect(names("gone", "shared")).toBeUndefined();

    // A chat write replaces the sessions object and each session, never these maps.
    expect(select({ a: { ...a }, b: { ...b } })).toBe(names);

    const renamed = {
      ...a,
      workspaces: new Map([["ws-1", workspace("ws-1", "shared", "Renamed")]]),
    };
    const afterRename = select({ a: renamed, b });
    expect(afterRename).not.toBe(names);
    expect(afterRename("a", "shared")).toBe("Renamed");

    const afterRemoval = select({ a: renamed });
    expect(afterRemoval).not.toBe(afterRename);
    expect(afterRemoval("b", "shared")).toBeUndefined();
  });

  // Factory cards look names up per project from selectors that run on every store write. Each
  // lookup used to copy and search the host's workspace map; one walk must serve all of them.
  it("answers every project on a host from one walk of its workspaces", () => {
    class WalkCountingWorkspaces extends Map<string, WorkspaceDescriptor> {
      walks = 0;
      override values() {
        this.walks += 1;
        return super.values();
      }
    }
    const workspaces = new WalkCountingWorkspaces(
      Array.from({ length: 20 }, (_, index) => {
        const entry = workspace(`ws-${index}`, `project-${index % 10}`, `Project ${index % 10}`);
        return [entry.id, entry] as const;
      }),
    );
    const sources: ProjectNameSources = { workspaces, projects: new Map() };

    for (let index = 0; index < 10; index += 1) {
      expect(hostProjectName(sources, `project-${index}`)).toBe(`Project ${index}`);
      expect(hostProjectName(sources, `project-${index}`)).toBe(`Project ${index}`);
    }
    expect(workspaces.walks).toBe(1);
  });
});
