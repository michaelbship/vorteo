import { describe, expect, it, test } from "vitest";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import {
  getAgentPresentationIndex,
  isWorkspaceRootAgent,
  resolveAgentPresentation,
} from "./workspace-root-policy";

function makeAgent(overrides: Partial<Agent> & { id: string; workspaceId: string | null }): Agent {
  return {
    cwd: "/repo",
    title: overrides.id,
    status: "idle",
    provider: "codex",
    createdAt: new Date(1),
    updatedAt: new Date(1),
    lastActivityAt: new Date(1),
    archivedAt: null,
    parentAgentId: null,
    ...overrides,
  } as Agent;
}

function makeWorkspace(
  id: string,
  overrides: Partial<WorkspaceDescriptor> = {},
): WorkspaceDescriptor {
  return {
    id,
    createdAt: null,
    lastUserMessageAt: null,
    projectId: "prj_1",
    projectDisplayName: "Vorteo",
    projectRootPath: "/repo",
    workspaceDirectory: `/repo/${id}`,
    projectKind: "git",
    workspaceKind: "directory",
    name: id,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
    ...overrides,
  };
}

describe("resolveAgentPresentation durable workspace boundary", () => {
  it.each([
    ["standing", { standing: true }],
    ["protected", { protected: true }],
    ["systemMembership", { systemMembership: { role: "builds-runner" } }],
    [
      "factoryMembership",
      {
        factoryMembership: {
          installationId: "project-factory:prj_1",
          projectId: "prj_1",
          serverId: "srv_1",
          role: "builds" as const,
        },
      },
    ],
  ])("stops climbing across workspaces when the agent's workspace is %s", (_label, flags) => {
    const coord = makeAgent({ id: "coord", workspaceId: "wks_coord" });
    const builds = makeAgent({ id: "builds", workspaceId: "wks_builds", parentAgentId: "coord" });
    const agents = new Map([
      [coord.id, coord],
      [builds.id, builds],
    ]);
    const workspaces = new Map([
      ["wks_coord", makeWorkspace("wks_coord")],
      ["wks_builds", makeWorkspace("wks_builds", flags)],
    ]);

    expect(resolveAgentPresentation({ agent: builds, agents, workspaces })).toEqual({
      rootAgentId: "builds",
      workspaceId: "wks_builds",
    });
    expect(getAgentPresentationIndex(agents, workspaces).get("builds")).toEqual({
      rootAgentId: "builds",
      workspaceId: "wks_builds",
    });
  });

  it("preserves intra-workspace subagent climbing inside a durable workspace without escaping to another workspace", () => {
    const coord = makeAgent({ id: "coord", workspaceId: "wks_coord" });
    const builds = makeAgent({ id: "builds", workspaceId: "wks_builds", parentAgentId: "coord" });
    const helper = makeAgent({ id: "helper", workspaceId: "wks_builds", parentAgentId: "builds" });
    const agents = new Map([
      [coord.id, coord],
      [builds.id, builds],
      [helper.id, helper],
    ]);
    const workspaces = new Map([
      ["wks_coord", makeWorkspace("wks_coord")],
      [
        "wks_builds",
        makeWorkspace("wks_builds", {
          standing: true,
          protected: true,
          systemMembership: { role: "builds-runner" },
        }),
      ],
    ]);

    expect(resolveAgentPresentation({ agent: helper, agents, workspaces })).toEqual({
      rootAgentId: "builds",
      workspaceId: "wks_builds",
    });
  });

  it("still climbs across non-durable workspaces and stops at a durable ancestor workspace", () => {
    const coord = makeAgent({ id: "coord", workspaceId: "wks_coord" });
    const builds = makeAgent({ id: "builds", workspaceId: "wks_builds", parentAgentId: "coord" });
    const worker = makeAgent({ id: "worker", workspaceId: "wks_worker", parentAgentId: "builds" });
    const directWorker = makeAgent({
      id: "direct_worker",
      workspaceId: "wks_direct_worker",
      parentAgentId: "coord",
    });
    const agents = new Map([
      [coord.id, coord],
      [builds.id, builds],
      [worker.id, worker],
      [directWorker.id, directWorker],
    ]);
    const workspaces = new Map([
      ["wks_coord", makeWorkspace("wks_coord")],
      ["wks_builds", makeWorkspace("wks_builds", { standing: true, protected: true })],
      ["wks_worker", makeWorkspace("wks_worker", { workspaceKind: "worktree" })],
      ["wks_direct_worker", makeWorkspace("wks_direct_worker", { workspaceKind: "worktree" })],
    ]);

    // Non-durable worker under non-durable coord still presents in wks_coord.
    expect(resolveAgentPresentation({ agent: directWorker, agents, workspaces })).toEqual({
      rootAgentId: "coord",
      workspaceId: "wks_coord",
    });
    // Non-durable worker under durable builds climbs to builds and stops at wks_builds.
    expect(resolveAgentPresentation({ agent: worker, agents, workspaces })).toEqual({
      rootAgentId: "builds",
      workspaceId: "wks_builds",
    });
  });

  it("invalidates getAgentPresentationIndex when the workspaces map transitions a workspace to durable", () => {
    const coord = makeAgent({ id: "coord", workspaceId: "wks_coord" });
    const builds = makeAgent({ id: "builds", workspaceId: "wks_builds", parentAgentId: "coord" });
    const agents = new Map([
      [coord.id, coord],
      [builds.id, builds],
    ]);
    const before = new Map([
      ["wks_coord", makeWorkspace("wks_coord")],
      ["wks_builds", makeWorkspace("wks_builds", { workspaceKind: "worktree" })],
    ]);
    const after = new Map([
      ["wks_coord", makeWorkspace("wks_coord")],
      [
        "wks_builds",
        makeWorkspace("wks_builds", {
          workspaceKind: "worktree",
          standing: true,
          protected: true,
          systemMembership: { role: "builds-runner" },
        }),
      ],
    ]);

    expect(getAgentPresentationIndex(agents, before).get("builds")).toEqual({
      rootAgentId: "coord",
      workspaceId: "wks_coord",
    });
    expect(getAgentPresentationIndex(agents, after).get("builds")).toEqual({
      rootAgentId: "builds",
      workspaceId: "wks_builds",
    });
  });

  it.each(["local_checkout", "directory"] as const)(
    "stops climbing across same-project %s workspaces so moved threads stay in their destination workspace",
    (workspaceKind) => {
      const coord = makeAgent({ id: "coord", workspaceId: "wks_redwood_office" });
      const movedThread = makeAgent({
        id: "tile_grout",
        workspaceId: "wks_kitchen_remodel",
        parentAgentId: "coord",
      });
      const intraHelper = makeAgent({
        id: "grout_calc",
        workspaceId: "wks_kitchen_remodel",
        parentAgentId: "tile_grout",
      });
      const agents = new Map([
        [coord.id, coord],
        [movedThread.id, movedThread],
        [intraHelper.id, intraHelper],
      ]);
      const workspaces = new Map([
        [
          "wks_redwood_office",
          makeWorkspace("wks_redwood_office", { projectId: "prj_redwood", workspaceKind }),
        ],
        [
          "wks_kitchen_remodel",
          makeWorkspace("wks_kitchen_remodel", { projectId: "prj_redwood", workspaceKind }),
        ],
      ]);

      expect(resolveAgentPresentation({ agent: movedThread, agents, workspaces })).toEqual({
        rootAgentId: "tile_grout",
        workspaceId: "wks_kitchen_remodel",
      });
      expect(resolveAgentPresentation({ agent: intraHelper, agents, workspaces })).toEqual({
        rootAgentId: "tile_grout",
        workspaceId: "wks_kitchen_remodel",
      });
    },
  );

  it("stops climbing across a Project boundary so cross-project threads stay visible in their target workspace", () => {
    const setupCoord = makeAgent({ id: "setup", workspaceId: "wks_redwood_office" });
    const targetLead = makeAgent({
      id: "lead_01",
      workspaceId: "wks_oak_remodel",
      parentAgentId: "setup",
    });
    const targetHelper = makeAgent({
      id: "helper_01",
      workspaceId: "wks_oak_remodel",
      parentAgentId: "lead_01",
    });
    const agents = new Map([
      [setupCoord.id, setupCoord],
      [targetLead.id, targetLead],
      [targetHelper.id, targetHelper],
    ]);
    const workspaces = new Map([
      ["wks_redwood_office", makeWorkspace("wks_redwood_office", { projectId: "prj_redwood" })],
      ["wks_oak_remodel", makeWorkspace("wks_oak_remodel", { projectId: "prj_oak_remodel" })],
    ]);

    expect(resolveAgentPresentation({ agent: targetLead, agents, workspaces })).toEqual({
      rootAgentId: "lead_01",
      workspaceId: "wks_oak_remodel",
    });
    // Helpers inside one workspace still roll up to its root thread without escaping to another project.
    expect(resolveAgentPresentation({ agent: targetHelper, agents, workspaces })).toEqual({
      rootAgentId: "lead_01",
      workspaceId: "wks_oak_remodel",
    });
  });

  it("stops climbing when workspaces belong to different explicit project memberships", () => {
    const setupCoord = makeAgent({ id: "setup", workspaceId: "wks_a" });
    const child = makeAgent({ id: "child", workspaceId: "wks_b", parentAgentId: "setup" });
    const agents = new Map([
      [setupCoord.id, setupCoord],
      [child.id, child],
    ]);
    const workspaces = new Map([
      [
        "wks_a",
        makeWorkspace("wks_a", {
          projectId: "prj_shared",
          projectMembership: { key: "proj:alpha", name: "Redwood Homes" },
        }),
      ],
      [
        "wks_b",
        makeWorkspace("wks_b", {
          projectId: "prj_shared",
          projectMembership: { key: "proj:beta", name: "Cedar Remodel" },
        }),
      ],
    ]);

    expect(resolveAgentPresentation({ agent: child, agents, workspaces })).toEqual({
      rootAgentId: "child",
      workspaceId: "wks_b",
    });
  });
});

describe("isWorkspaceRootAgent", () => {
  test("treats an agent without a parent as a workspace root", () => {
    expect(isWorkspaceRootAgent({ parentAgentId: null, workspaceId: "wks_a" }, undefined)).toBe(
      true,
    );
  });

  test("treats a child whose parent is missing or unavailable as a workspace root", () => {
    expect(
      isWorkspaceRootAgent({ parentAgentId: "missing-parent", workspaceId: "wks_a" }, undefined),
    ).toBe(true);
  });

  test("treats a child whose parent is archived as a workspace root", () => {
    expect(
      isWorkspaceRootAgent(
        { parentAgentId: "archived-parent", workspaceId: "wks_a" },
        { workspaceId: "wks_a", archivedAt: new Date("2026-12-09T00:00:00.000Z") },
      ),
    ).toBe(true);
  });

  test("keeps a same-workspace child with an active parent non-root", () => {
    expect(
      isWorkspaceRootAgent(
        { parentAgentId: "active-parent", workspaceId: "wks_a" },
        { workspaceId: "wks_a", archivedAt: null },
      ),
    ).toBe(false);
  });

  test("treats a cross-workspace child as a workspace root", () => {
    expect(
      isWorkspaceRootAgent(
        { parentAgentId: "active-parent", workspaceId: "wks_child" },
        { workspaceId: "wks_parent", archivedAt: null },
      ),
    ).toBe(true);
  });
});
