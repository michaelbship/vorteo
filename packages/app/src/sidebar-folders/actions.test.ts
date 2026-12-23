import { beforeEach, describe, expect, test } from "vitest";
import { THREAD_FOLDER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { sidebarThreadEntry } from "@getpaseo/protocol/sidebar-folders";
import { treeFolderIdForProject, treeFolderIdForSpace } from "@getpaseo/protocol/sidebar-tree";
import {
  emptySidebarState,
  type SidebarFolder,
  type SidebarState,
  type SidebarStatePatch,
} from "@getpaseo/protocol/sidebar-state";
import { subscribeSidebarChanges } from "@/sidebar-state/changes";
import { applyLocalSidebar, readLocalSidebar } from "@/sidebar-state/local";
import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import {
  fileThreadInFolder,
  forgetArchivedThread,
  placeCreatedWorkspaceInFolder,
  placeSidebarEntry,
  reorderSidebarRows,
  setStartingPlace,
  type ThreadFilingPorts,
} from "./actions";
import { resolveStartPlace } from "./start-place";
import { SidebarFolderStateSchema } from "./store";
import { groupThreadsByFolder, threadFolderOf, type ThreadFilingPlan } from "./thread-filing";

beforeEach(() => {
  applyLocalSidebar(emptySidebarState());
  useSidebarSyncStatus.setState({ threadFoldersSupported: false, hostSnapshotApplied: false });
});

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

function rootFolder(id: string, parentId: string | null = null): SidebarFolder {
  return { id, name: id, parentId, scope: { kind: "root" }, createdAt: "2026-12-19T00:00:00Z" };
}

const HOST = "daemon-host";
const DEV = "daemon-dev";

/** Folders "house" and "kitchen"; "pantry" was removed and forwards to "kitchen". */
function filedSidebar(): SidebarState {
  return {
    ...emptySidebarState(),
    sidebarFolders: { house: rootFolder("house"), kitchen: rootFolder("kitchen", "house") },
    itemFolder: {},
    childOrder: {},
    collapsedFolders: {},
    folderPlaces: { kitchen: { serverId: HOST, path: "/kitchen" } },
    startingPlaces: { [HOST]: { path: "/start" } },
    folderForward: { pantry: "kitchen" },
  };
}

function thread(folderId?: string, serverId = DEV) {
  return {
    serverId,
    id: "thread-1",
    labels: folderId === undefined ? {} : { [THREAD_FOLDER_ID_LABEL]: folderId },
  };
}

function recordingPorts() {
  const writes: ThreadFilingPlan[] = [];
  const ports: ThreadFilingPorts = {
    writeLabels: async (plan) => {
      writes.push(plan);
    },
  };
  return { writes, ports };
}

function recordPatches(): { patches: SidebarStatePatch[]; stop: () => void } {
  const patches: SidebarStatePatch[] = [];
  return { patches, stop: subscribeSidebarChanges((patch) => patches.push(patch)) };
}

describe("folders that hold threads", () => {
  test("with the feature off nothing is written and nothing reads differently", async () => {
    // A sidebar from a daemon that has never heard of the new records reads back key for key.
    const before: SidebarState = {
      ...emptySidebarState(),
      projectOrder: ["project"],
      sidebarFolders: { house: rootFolder("house") },
      itemFolder: { project: "house" },
      childOrder: { root: ["folder:house"] },
      collapsedFolders: { house: true },
    };
    applyLocalSidebar(before);
    expect(readLocalSidebar()).toEqual(before);
    expect(Object.keys(readLocalSidebar())).toEqual(Object.keys(before));

    // Records left in the cache by a newer daemon are inert once the feature is off.
    applyLocalSidebar(filedSidebar());
    const stored = readLocalSidebar();
    const { writes, ports } = recordingPorts();
    const { patches, stop } = recordPatches();
    expect(fileThreadInFolder({ thread: thread(), folderId: "kitchen" }, ports)).toBeNull();
    expect(setStartingPlace(HOST, "/elsewhere")).toBeNull();
    stop();
    expect(writes).toEqual([]);
    expect(patches).toEqual([]);
    expect(readLocalSidebar()).toEqual(stored);
    expect(
      resolveStartPlace({
        supported: false,
        picked: null,
        folderId: "kitchen",
        folders: stored.sidebarFolders ?? {},
        folderPlaces: stored.folderPlaces,
        folderForward: stored.folderForward,
        startingPlaces: stored.startingPlaces,
        serverId: HOST,
      }),
    ).toEqual({ place: null, source: "none", folderId: null, skipped: [] });
  });

  test("the three records travel both ways and leave when the daemon drops them", () => {
    applyLocalSidebar(filedSidebar());
    expect(readLocalSidebar()).toEqual(filedSidebar());
    const older = filedSidebar();
    delete older.folderPlaces;
    delete older.startingPlaces;
    delete older.folderForward;
    applyLocalSidebar(older);
    expect(readLocalSidebar()).toEqual(older);
  });

  // Rows V1 to V6 of the showing table.
  test.each([
    { row: "V1 an existing folder", label: "kitchen", shows: "kitchen" },
    { row: "V2 a removed folder with a forward", label: "pantry", shows: "kitchen" },
    { row: "V3 a forward loop", label: "loop-a", shows: null },
    { row: "V4 a folder the app does not know", label: "elsewhere", shows: null },
    { row: "V5 an empty label", label: "", shows: null },
    { row: "V5 a blank label", label: "  ", shows: null },
    { row: "V5 no label", label: undefined, shows: null },
    { row: "V4 a built-in object key", label: "constructor", shows: null },
  ])("a thread shows by its label: $row", ({ label, shows }) => {
    const treeFolders = filedSidebar().sidebarFolders ?? {};
    const forward = { pantry: "kitchen", "loop-a": "loop-b", "loop-b": "loop-a" };
    expect(threadFolderOf(thread(label), treeFolders, forward)).toBe(shows);
  });

  // The folder sidebar's rule, rows V7 to V11: the label, else the folder made for the thread's
  // Space, else the one made for its Project, else the top.
  test.each([
    { row: "V7 no label: the Space's folder", label: undefined, shows: "space" },
    { row: "V8 an empty label is the owner's choice of the top", label: "", shows: null },
    {
      row: "V9 a label nobody knows falls to the Space's folder",
      label: "elsewhere",
      shows: "space",
    },
    { row: "V10 a folder forwarded to the top stays at the top", label: "attic", shows: null },
    {
      row: "V6 a folder only today's sidebar has falls to the Space's folder",
      label: "bugs",
      shows: "space",
    },
    { row: "V1 the label wins over the Space's folder", label: "kitchen", shows: "kitchen" },
  ])("a thread shows in the folder sidebar: $row", ({ label, shows }) => {
    const spaceFolder = treeFolderIdForSpace(DEV, "space-1");
    const folders = { kitchen: rootFolder("kitchen"), [spaceFolder]: rootFolder(spaceFolder) };
    const filed = { ...thread(label), spaceId: "space-1", projectKey: "project-1" };
    expect(threadFolderOf(filed, folders, { attic: null })).toBe(
      shows === "space" ? spaceFolder : shows,
    );
  });

  test("V11 a thread with no Space folder shows in its Project's folder", () => {
    const projectFolder = treeFolderIdForProject("project-1");
    const filed = { ...thread(), spaceId: "space-1", projectKey: "project-1" };
    expect(threadFolderOf(filed, { [projectFolder]: rootFolder(projectFolder) }, undefined)).toBe(
      projectFolder,
    );
  });

  test("the folder sidebar's records travel both ways and stay absent until sent", () => {
    const tree: SidebarState = {
      ...filedSidebar(),
      treeFolders: {
        shed: { id: "shed", name: "Shed", parentId: null, createdAt: "2026-12-19T00:00:00Z" },
      },
      treeOrder: { root: ["folder:shed"], "folder:shed": [`thread:${DEV}:thread-1`] },
      treeCollapsed: { shed: true },
      treePinned: { shed: true },
      treeArchived: {},
      treeSetup: { [HOST]: { at: "2026-12-19T00:00:00Z" } },
      sidebarViewMode: "directory",
    };
    applyLocalSidebar(tree);
    expect(readLocalSidebar()).toEqual(tree);
    // A thread may be moved into a folder of the folder sidebar.
    useSidebarSyncStatus.setState({ threadFoldersSupported: true, hostSnapshotApplied: true });
    const { writes, ports } = recordingPorts();
    expect(fileThreadInFolder({ thread: thread(), folderId: "shed" }, ports)).not.toBeNull();
    expect(writes.map((write) => write.labels)).toEqual([{ [THREAD_FOLDER_ID_LABEL]: "shed" }]);
    // T4 after the set-up: a folder only today's sidebar has is not a target, because the
    // folder sidebar would not draw the thread there.
    expect(fileThreadInFolder({ thread: thread(), folderId: "kitchen" }, ports)).toBeNull();
    expect(writes).toHaveLength(1);
    // A sidebar from a daemon without them drops every one from the cache.
    applyLocalSidebar(filedSidebar());
    expect(readLocalSidebar()).toEqual(filedSidebar());
  });

  test("groups threads by the folder they show in, in the order given", () => {
    const { sidebarFolders, folderForward } = filedSidebar();
    const threads = [
      { ...thread("pantry"), id: "a" },
      { ...thread(), id: "b" },
      { ...thread("kitchen"), id: "c" },
      { ...thread("gone"), id: "d" },
    ];
    const groups = groupThreadsByFolder(threads, sidebarFolders ?? {}, folderForward);
    expect(groups.get("kitchen")?.map((member) => member.id)).toEqual(["a", "c"]);
    expect(groups.get(null)?.map((member) => member.id)).toEqual(["b", "d"]);
    expect([...groups.keys()]).toEqual(["kitchen", null]);
  });

  // Rows T1 to T8 of the filing table. `write` is the label value sent, or null for no write.
  test.each([
    {
      row: "T1 the thread's own daemon is older: every daemon keeps labels",
      from: undefined,
      to: "kitchen",
      write: "kitchen",
    },
    {
      row: "T2 from the top into a folder",
      from: undefined,
      to: "kitchen",
      write: "kitchen",
    },
    {
      row: "T2 from one folder to another",
      from: "house",
      to: "kitchen",
      write: "kitchen",
    },
    { row: "T3 to the top", from: "kitchen", to: null, write: "" },
    {
      row: "T4 a folder the app does not know",
      from: undefined,
      to: "gone",
      write: null,
    },
    {
      row: "T4 a built-in object key",
      from: undefined,
      to: "constructor",
      write: null,
    },
    {
      row: "T5 already in that folder",
      from: "kitchen",
      to: "kitchen",
      write: null,
    },
    { row: "T5 already put at the top", from: "", to: null, write: null },
    { row: "T3 no label, to the top", from: undefined, to: null, write: "" },
    {
      row: "T6 filed by a forward only",
      from: "pantry",
      to: "kitchen",
      write: "kitchen",
    },
    {
      row: "T8 a folder id over the limit",
      from: undefined,
      to: "x".repeat(201),
      write: null,
    },
  ])("filing writes one label on the thread's daemon: $row", async ({ from, to, write }) => {
    applyLocalSidebar({
      ...filedSidebar(),
      sidebarFolders: {
        ...filedSidebar().sidebarFolders,
        ["x".repeat(201)]: rootFolder("x".repeat(201)),
      },
    });
    useSidebarSyncStatus.setState({ threadFoldersSupported: true, hostSnapshotApplied: true });
    const { writes, ports } = recordingPorts();
    const { patches, stop } = recordPatches();
    const result = fileThreadInFolder({ thread: thread(from), folderId: to }, ports);
    await result;
    stop();
    expect(result === null).toBe(write === null);
    expect(writes).toEqual(
      write === null
        ? []
        : [{ serverId: DEV, agentId: "thread-1", labels: { [THREAD_FOLDER_ID_LABEL]: write } }],
    );
    // The label is the whole move: nothing goes to the sidebar's daemon.
    expect(patches).toEqual([]);
  });

  test("T7 and T8: a failed label write reaches the caller; a thread without ids is refused", async () => {
    applyLocalSidebar(filedSidebar());
    useSidebarSyncStatus.setState({ threadFoldersSupported: true, hostSnapshotApplied: true });
    const failing: ThreadFilingPorts = {
      writeLabels: async () => {
        throw new Error("refused by the daemon");
      },
    };
    await expect(
      fileThreadInFolder({ thread: thread(), folderId: "kitchen" }, failing),
    ).rejects.toThrow("refused by the daemon");
    const { writes, ports } = recordingPorts();
    expect(
      fileThreadInFolder({ thread: { ...thread(), id: "" }, folderId: "kitchen" }, ports),
    ).toBeNull();
    expect(
      fileThreadInFolder({ thread: thread(undefined, ""), folderId: "kitchen" }, ports),
    ).toBeNull();
    expect(writes).toEqual([]);
  });

  test("a starting place is written as one key and refused when not valid", () => {
    applyLocalSidebar(filedSidebar());
    useSidebarSyncStatus.setState({ threadFoldersSupported: true, hostSnapshotApplied: true });
    const { patches, stop } = recordPatches();
    // P3: refused.
    expect(setStartingPlace("", "/start")).toBeNull();
    expect(setStartingPlace("x".repeat(201), "/start")).toBeNull();
    expect(setStartingPlace(DEV, "")).toBeNull();
    expect(setStartingPlace(DEV, "x".repeat(8193))).toBeNull();
    expect(patches).toEqual([]);
    // P4 and P5: one key each.
    expect(setStartingPlace(DEV, "/dev")).toBe(true);
    expect(setStartingPlace(HOST, null)).toBe(true);
    stop();
    expect(patches).toEqual([
      { startingPlaces: { [DEV]: { path: "/dev" } } },
      { startingPlaces: { [HOST]: null } },
    ]);
    expect(readLocalSidebar().startingPlaces).toEqual({ [DEV]: { path: "/dev" } });
    // The records beside it are untouched.
    expect(readLocalSidebar().folderPlaces).toEqual(filedSidebar().folderPlaces);
    expect(readLocalSidebar().folderForward).toEqual({ pantry: "kitchen" });
  });

  test("M3 and M4: nothing is written until this sidebar host's own state has arrived", async () => {
    // The cache still holds an earlier session's folders; the host has not answered yet.
    applyLocalSidebar(filedSidebar());
    useSidebarSyncStatus.setState({ threadFoldersSupported: true, hostSnapshotApplied: false });
    const { writes, ports } = recordingPorts();
    const { patches, stop } = recordPatches();
    expect(fileThreadInFolder({ thread: thread(), folderId: "kitchen" }, ports)).toBeNull();
    expect(setStartingPlace(HOST, "/elsewhere")).toBeNull();
    stop();
    expect(writes).toEqual([]);
    expect(patches).toEqual([]);
    expect(readLocalSidebar()).toEqual(filedSidebar());
  });

  test("M5: a damaged record in the stored cache is dropped alone", () => {
    const stored = {
      sidebarFolders: { house: rootFolder("house") },
      itemFolder: { project: "house" },
      childOrder: {},
      collapsedFolders: {},
      folderPlaces: { house: { serverId: HOST, path: "/house" } },
      startingPlaces: { "": { path: "/start" } },
      folderForward: { attic: "x".repeat(201) },
      treeFolders: { shed: null },
      treeOrder: { root: [""] },
      treeCollapsed: { shed: true },
      sidebarViewMode: "",
    };
    expect(SidebarFolderStateSchema.parse(stored)).toEqual({
      sidebarFolders: { house: rootFolder("house") },
      itemFolder: { project: "house" },
      childOrder: {},
      collapsedFolders: {},
      folderPlaces: { house: { serverId: HOST, path: "/house" } },
      treeCollapsed: { shed: true },
    });
  });

  test("L1: a place nobody could use is refused", () => {
    applyLocalSidebar(filedSidebar());
    useSidebarSyncStatus.setState({ threadFoldersSupported: true, hostSnapshotApplied: true });
    const { patches, stop } = recordPatches();
    expect(setStartingPlace("  ", "/start")).toBeNull();
    expect(setStartingPlace(HOST, " \t")).toBeNull();
    expect(setStartingPlace(HOST, "/a\0b")).toBeNull();
    // A real directory name may begin or end with a space.
    expect(setStartingPlace(HOST, "/work/ notes ")).toBe(true);
    stop();
    expect(patches).toEqual([{ startingPlaces: { [HOST]: { path: "/work/ notes " } } }]);
  });

  test("an archived thread's saved position is dropped, only when one is saved", () => {
    const saved = sidebarThreadEntry(HOST, "thread-1");
    const last = sidebarThreadEntry(HOST, "thread-3");
    applyLocalSidebar({
      ...emptySidebarState(),
      treeFolders: {
        shed: { id: "shed", name: "Shed", parentId: null, createdAt: "2026-12-19T00:00:00Z" },
      },
      treeOrder: { root: ["folder:shed", saved, last] },
    });
    useSidebarSyncStatus.setState({ threadFoldersSupported: true, hostSnapshotApplied: true });
    const { patches, stop } = recordPatches();
    expect(forgetArchivedThread({ serverId: HOST, threadId: "thread-1" })).toBe(true);
    // A thread with no saved position, the last one that says where threads stand among the
    // folders, and a sidebar host that does not file threads.
    expect(forgetArchivedThread({ serverId: HOST, threadId: "thread-2" })).toBeNull();
    expect(forgetArchivedThread({ serverId: HOST, threadId: "thread-3" })).toBeNull();
    useSidebarSyncStatus.setState({ threadFoldersSupported: false });
    expect(forgetArchivedThread({ serverId: HOST, threadId: "thread-1" })).toBeNull();
    stop();
    expect(patches).toEqual([{ dropEntries: [saved] }]);
  });
});
