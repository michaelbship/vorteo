import { describe, expect, test } from "vitest";
import {
  applySidebarStatePatch,
  emptySidebarState,
  type SidebarFolder,
  type SidebarState,
} from "@getpaseo/protocol/sidebar-state";
import { buildDemoFolderTree } from "./demo";
import { buildFolderTree, flattenFolderTree, type FolderViewThread } from "./rows";
import { planFolderSetup, type ExistingSidebar, type FolderSetupInput } from "./setup";
import { readTreeState, treeFolderIdForProject, treeFolderIdForSpace } from "./tree-wire";

const AT = "2026-12-19T00:00:00.000Z";

function oldFolder(id: string, scope: SidebarFolder["scope"], parentId: string | null = null) {
  return { id, name: id.toUpperCase(), parentId, scope, createdAt: "2026-11-01T00:00:00.000Z" };
}

const EXISTING: ExistingSidebar = {
  sidebarFolders: {
    clients: oldFolder("clients", { kind: "root" }),
    drafts: oldFolder("drafts", { kind: "project", projectKey: "homes" }),
  },
  itemFolder: { homes: "clients", "host:kitchen": "drafts" },
  childOrder: {
    root: ["permits", "folder:clients"],
    "project:homes": ["host:bath", "folder:drafts"],
  },
  projectOrder: ["homes", "permits"],
  workspaceOrderByProject: { homes: ["host:kitchen", "host:bath"], permits: ["dev:sign-off"] },
};

const HOST: Omit<FolderSetupInput, "tree"> = {
  serverId: "host",
  at: AT,
  editId: "set-up-host",
  existing: EXISTING,
  projects: [
    { key: "homes", name: "Redwood Homes", directory: "/work/homes" },
    { key: "permits", name: "City Permits", directory: null },
  ],
  spaces: [
    {
      id: "kitchen",
      projectKey: "homes",
      name: "Oak St Kitchen",
      directory: "/work/homes",
      pinned: true,
    },
    { id: "bath", projectKey: "homes", name: "Bath", directory: "/work/homes-bath", pinned: false },
  ],
};

const DEV: Omit<FolderSetupInput, "tree"> = {
  serverId: "dev",
  editId: "set-up-dev",
  at: "2026-12-20T00:00:00.000Z",
  existing: EXISTING,
  projects: [{ key: "permits", name: "City Permits", directory: "/srv/permits" }],
  spaces: [
    {
      id: "sign-off",
      projectKey: "permits",
      name: "Sign-off",
      directory: "/srv/permits",
      pinned: false,
    },
  ],
};

function thread(
  serverId: string,
  id: string,
  spaceId: string,
  projectKey: string,
): FolderViewThread {
  return {
    serverId,
    id,
    title: id,
    labels: {},
    spaceId,
    projectKey,
    directoryKey: projectKey,
    worktree: false,
    starterId: null,
    archived: false,
  };
}

const THREADS = [
  thread("host", "cabinets", "kitchen", "homes"),
  thread("host", "tiles", "bath", "homes"),
  thread("dev", "permit", "sign-off", "permits"),
];

function outline(state: SidebarState): string[] {
  const tree = readTreeState(state);
  return flattenFolderTree(buildFolderTree({ tree, threads: THREADS })).map(
    (row) =>
      `${"  ".repeat(row.depth)}${row.kind === "folder" ? row.node.folder.name : row.node.thread.id}`,
  );
}

function setUp(state: SidebarState, daemon: Omit<FolderSetupInput, "tree">): SidebarState {
  const patch = planFolderSetup({ ...daemon, tree: readTreeState(state) });
  expect(patch).not.toBeNull();
  return applySidebarStatePatch(state, patch ?? {});
}

describe("the folder sidebar's set-up", () => {
  test("day one looks like today: every folder, Project and Space where it sat, threads filed by rule", () => {
    const state = setUp(emptySidebarState(), HOST);
    expect(outline(state)).toEqual([
      "City Permits",
      "  permit",
      "CLIENTS",
      "  Redwood Homes",
      "    Bath",
      "      tiles",
      "    DRAFTS",
      "      Oak St Kitchen",
      "        cabinets",
    ]);
    // An existing folder keeps its id, so a thread filed in it shows in the same folder.
    expect(Object.keys(state.treeFolders ?? {})).toEqual(
      expect.arrayContaining(["clients", "drafts"]),
    );
    expect(state.folderPlaces).toEqual({
      [treeFolderIdForProject("homes")]: { serverId: "host", path: "/work/homes" },
      [treeFolderIdForSpace("host", "kitchen")]: { serverId: "host", path: "/work/homes" },
      [treeFolderIdForSpace("host", "bath")]: { serverId: "host", path: "/work/homes-bath" },
    });
    expect(state.treePinned).toEqual({ [treeFolderIdForSpace("host", "kitchen")]: true });
    // Today's sidebar is not touched.
    expect(state.sidebarFolders).toBeUndefined();
    expect(state.projectOrder).toEqual([]);
  });

  test("run twice it gives the same patch, and once the Host has recorded it, none", () => {
    const first = planFolderSetup({ ...HOST, tree: readTreeState(emptySidebarState()) });
    const second = planFolderSetup({ ...HOST, tree: readTreeState(emptySidebarState()) });
    expect(second).toEqual(first);
    const state = setUp(emptySidebarState(), HOST);
    expect(planFolderSetup({ ...HOST, tree: readTreeState(state) })).toBeNull();
    // S1: a second device that had not heard yet sends the same set-up; nothing changes.
    expect(applySidebarStatePatch(state, first!)).toEqual(state);
  });

  test("a daemon that connects later is set up on its own, and what the owner changed stands", () => {
    let state = setUp(emptySidebarState(), HOST);
    const homes = treeFolderIdForProject("homes");
    const bath = treeFolderIdForSpace("host", "bath");
    // The owner renames a folder and tidies one away before the second daemon appears.
    state = applySidebarStatePatch(state, { treeFolderEdits: { [homes]: { name: "Homes" } } });
    state = applySidebarStatePatch(state, { editId: "remove-bath", treeFolders: { [bath]: null } });
    state = setUp(state, DEV);
    expect(outline(state)).toEqual([
      "City Permits",
      "  Sign-off",
      "    permit",
      "CLIENTS",
      "  Homes",
      "    tiles",
      "    DRAFTS",
      "      Oak St Kitchen",
      "        cabinets",
    ]);
    expect(Object.keys(state.treeSetup ?? {}).sort()).toEqual(["dev", "host"]);
    // S2: the tidied folder is not made again, even by a device that plans the Host anew.
    // A new attempt with its own id, so the Host's set-up rule decides, not its id memory.
    const again = planFolderSetup({ ...HOST, editId: "set-up-again", tree: { treeSetup: {} } })!;
    expect(applySidebarStatePatch(state, again).treeFolders?.[bath]).toBeUndefined();
  });

  test("the Demo's tree is the set-up of its made-up Projects and Spaces", () => {
    const tree = buildDemoFolderTree({
      serverId: "demo",
      at: AT,
      projects: [{ key: "atlas", name: "Atlas", directory: "/demo/atlas" }],
      spaces: [
        {
          id: "design",
          projectKey: "atlas",
          name: "Design",
          directory: "/demo/atlas/design",
          pinned: false,
        },
      ],
    });
    const rows = flattenFolderTree(
      buildFolderTree({ tree, threads: [thread("demo", "navigation", "design", "atlas")] }),
    );
    expect(rows.map((row) => row.key)).toEqual([
      `folder:${treeFolderIdForProject("atlas")}`,
      `folder:${treeFolderIdForSpace("demo", "design")}`,
      "thread:demo:navigation",
    ]);
  });

  test("M8, M13, L4: one over-long name, path or list, or a reserved word as a key, does not block the set-up", () => {
    const longName = `${"n".repeat(199)}\u{1F600}tail`;
    const many = Array.from({ length: 10001 }, (_, index) => ({
      id: `s${index}`,
      projectKey: "constructor",
      name: `Space ${index}`,
      directory: null,
      pinned: false,
    }));
    const state = setUp(emptySidebarState(), {
      serverId: "host",
      at: AT,
      editId: "set-up-long",
      existing: {
        ...EXISTING,
        sidebarFolders: {},
        itemFolder: {},
        childOrder: {},
        projectOrder: [],
      },
      projects: [
        { key: "long", name: longName, directory: `/${"d".repeat(8192)}` },
        { key: "blank", name: "   ", directory: "/work/blank" },
        { key: "constructor", name: "Reserved", directory: null },
      ],
      spaces: many,
    });
    const folders = state.treeFolders ?? {};
    // The name is cut to what a folder may hold, never through the middle of a character.
    expect(folders[treeFolderIdForProject("long")]?.name).toBe("n".repeat(199));
    // A Project with no usable name is named by its key rather than dropped.
    expect(folders[treeFolderIdForProject("blank")]?.name).toBe("blank");
    // The over-long directory is not stored as a place; the valid one is.
    expect(Object.keys(state.folderPlaces ?? {})).toEqual([treeFolderIdForProject("blank")]);
    // Every folder has its place in its parent's list, and a list never passes the limit, so a
    // Space past the limit gets no folder; its threads show in their Project's folder.
    expect(Object.keys(folders)).toHaveLength(10003);
    expect(state.treeOrder?.[`folder:${treeFolderIdForProject("constructor")}`]).toHaveLength(
      10000,
    );
  });

  test("M9: a Space or Project passed twice is set up from one whole record, the later one", () => {
    const state = setUp(emptySidebarState(), {
      ...HOST,
      projects: [...HOST.projects, { key: "homes", name: "Homes, renamed", directory: null }],
      spaces: [
        ...HOST.spaces,
        {
          id: "kitchen",
          projectKey: "homes",
          name: "Kitchen, renamed",
          directory: null,
          pinned: false,
        },
      ],
    });
    const kitchen = treeFolderIdForSpace("host", "kitchen");
    expect(state.treeFolders?.[kitchen]?.name).toBe("Kitchen, renamed");
    // The earlier record's directory and pin do not leak into the later one.
    expect(state.treePinned?.[kitchen]).toBeUndefined();
    expect(state.folderPlaces?.[kitchen]).toBeUndefined();
    expect(state.folderPlaces?.[treeFolderIdForProject("homes")]).toBeUndefined();
  });
});
