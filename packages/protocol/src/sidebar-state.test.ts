import { describe, expect, test } from "vitest";
import { THREAD_FOLDER_ID_LABEL, getThreadFolderId } from "./agent-labels.js";
import {
  SidebarFolderPatchError,
  parseSidebarThreadEntry,
  resolveForwardedFolder,
  sidebarThreadEntry,
} from "./sidebar-folders.js";
import {
  resolveThreadTreeFolder,
  sidebarPatchRunsTreeSetup,
  treeFolderIdForProject,
  treeFolderIdForSpace,
} from "./sidebar-tree.js";
import {
  SIDEBAR_ORDER_LIMIT,
  SidebarStatePatchSchema,
  SidebarStateSchema,
  parseStoredSidebarSnapshot,
  applySidebarStatePatch,
  emptySidebarState,
  mergeSidebarStatePatch,
  type SidebarFolder,
  type SidebarFolderScope,
  type SidebarState,
} from "./sidebar-state.js";

const ROOT: SidebarFolderScope = { kind: "root" };

function folder(id: string, parentId: string | null, scope: SidebarFolderScope = ROOT) {
  return { id, name: id, parentId, scope, createdAt: "2026-10-22T00:00:00.000Z" };
}

function stateWith(folders: SidebarFolder[], extra: Partial<SidebarState> = {}): SidebarState {
  return {
    ...emptySidebarState(),
    sidebarFolders: Object.fromEntries(folders.map((entry) => [entry.id, entry])),
    itemFolder: {},
    childOrder: {},
    collapsedFolders: {},
    ...extra,
  };
}

function parents(state: SidebarState): Record<string, string | null> {
  return Object.fromEntries(
    Object.values(state.sidebarFolders ?? {}).map((entry) => [entry.id, entry.parentId]),
  );
}

describe("sidebar folder state", () => {
  test("older states without folder fields stay unchanged by ordinary patches", () => {
    const state = applySidebarStatePatch(emptySidebarState(), { projectOrder: ["a", "b"] });
    expect(state).toEqual({ ...emptySidebarState(), projectOrder: ["a", "b"] });
    expect("sidebarFolders" in state).toBe(false);
  });

  test("an older client's schema ignores the folder fields it does not know", () => {
    const legacy = SidebarStateSchema.pick({ projectOrder: true, workspaceOrderByProject: true });
    const state = stateWith([folder("f", null)], {
      projectOrder: ["a", "b"],
      itemFolder: { a: "f" },
    });
    expect(legacy.parse(state)).toEqual({ projectOrder: ["a", "b"], workspaceOrderByProject: {} });
  });

  test("merging patches keeps removals so they reach the stored state", () => {
    const merged = mergeSidebarStatePatch(
      { sidebarFolders: { a: folder("a", null) }, itemFolder: { p: "a" } },
      { sidebarFolders: { a: null, b: folder("b", null) }, itemFolder: { q: "b" } },
    );
    expect(merged.sidebarFolders).toEqual({ a: null, b: folder("b", null) });
    expect(merged.itemFolder).toEqual({ p: "a", q: "b" });
    expect(SidebarStatePatchSchema.parse(merged)).toEqual(merged);
  });

  test("nests folders more than three levels deep", () => {
    const chain = ["a", "b", "c", "d", "e"].map((id, index, ids) =>
      folder(id, index === 0 ? null : ids[index - 1]!),
    );
    const state = applySidebarStatePatch(stateWith([]), {
      sidebarFolders: Object.fromEntries(chain.map((entry) => [entry.id, entry])),
      itemFolder: { project: "e" },
    });
    expect(parents(state)).toEqual({ a: null, b: "a", c: "b", d: "c", e: "d" });
    expect(state.itemFolder).toEqual({ project: "e" });
  });

  test("a move that would form a cycle returns to its previous parent", () => {
    const state = stateWith([folder("a", null), folder("b", "a"), folder("c", "b")]);
    const next = applySidebarStatePatch(state, { sidebarFolders: { a: folder("a", "c") } });
    expect(parents(next)).toEqual({ a: null, b: "a", c: "b" });
  });

  test("concurrent moves into each other keep the first accepted move", () => {
    const state = stateWith([folder("x", null), folder("y", null)]);
    const first = applySidebarStatePatch(state, { sidebarFolders: { x: folder("x", "y") } });
    const second = applySidebarStatePatch(first, { sidebarFolders: { y: folder("y", "x") } });
    expect(parents(second)).toEqual({ x: "y", y: null });
  });

  test("rejects a folder that names itself as parent", () => {
    expect(() =>
      applySidebarStatePatch(stateWith([]), { sidebarFolders: { a: folder("a", "a") } }),
    ).toThrow(SidebarFolderPatchError);
  });

  test("parents must exist and share the folder's scope", () => {
    const project: SidebarFolderScope = { kind: "project", projectKey: "p" };
    const next = applySidebarStatePatch(stateWith([folder("root", null)]), {
      sidebarFolders: {
        inner: folder("inner", "root", project),
        orphan: folder("orphan", "missing"),
      },
    });
    expect(parents(next)).toEqual({ root: null, inner: null, orphan: null });
  });

  test("projects map only to root folders and workspaces only to their own project", () => {
    const project: SidebarFolderScope = { kind: "project", projectKey: "p" };
    const other: SidebarFolderScope = { kind: "project", projectKey: "q" };
    const state = stateWith(
      [folder("root", null), folder("pf", null, project), folder("qf", null, other)],
      { projectOrder: ["p", "q"], workspaceOrderByProject: { p: ["s:w1", "s:w2"] } },
    );
    const next = applySidebarStatePatch(state, {
      itemFolder: { p: "pf", q: "root", "s:w1": "pf", "s:w2": "qf", "s:new": "pf", "s:x": "root" },
    });
    expect(next.itemFolder).toEqual({ q: "root", "s:w1": "pf", "s:new": "pf", "s:x": "root" });
  });

  test("removing a folder moves its folders, items and order to its parent", () => {
    const state = stateWith([folder("top", null), folder("mid", "top"), folder("leaf", "mid")], {
      projectOrder: ["a", "b", "c"],
      itemFolder: { a: "mid", b: "leaf", c: "top" },
      childOrder: {
        root: ["folder:top"],
        "folder:top": ["c", "folder:mid"],
        "folder:mid": ["folder:leaf", "a"],
        "folder:leaf": ["b"],
      },
      collapsedFolders: { mid: true },
    });
    const next = applySidebarStatePatch(state, { sidebarFolders: { mid: null } });
    expect(parents(next)).toEqual({ top: null, leaf: "top" });
    expect(next.itemFolder).toEqual({ a: "top", b: "leaf", c: "top" });
    expect(next.childOrder).toEqual({
      root: ["folder:top"],
      "folder:top": ["c", "folder:leaf", "a"],
      "folder:leaf": ["b"],
    });
    expect(next.collapsedFolders).toEqual({});
  });

  test("removing nested folders together lifts everything to the surviving ancestor", () => {
    const state = stateWith([folder("top", null), folder("mid", "top")], {
      projectOrder: ["a", "b"],
      itemFolder: { a: "top", b: "mid" },
      childOrder: {
        root: ["x", "folder:top", "y"],
        "folder:top": ["folder:mid", "a"],
        "folder:mid": ["b"],
      },
    });
    const next = applySidebarStatePatch(state, { sidebarFolders: { top: null, mid: null } });
    expect(next.sidebarFolders).toEqual({});
    expect(next.itemFolder).toEqual({});
    expect(next.childOrder).toEqual({ root: ["x", "b", "a", "y"] });
  });

  test("placeFirst puts only missing keys first, against the Host's current order", () => {
    const state = stateWith([], {
      projectOrder: ["b", "a"],
      workspaceOrderByProject: { p: ["s:2", "s:1"] },
      childOrder: { "project:p": ["s:1", "s:2"] },
    });
    // Two devices saw the same new rows; merging and replaying their patches is idempotent.
    const fromDevice = { placeFirst: { projectOrder: ["c", "a"] } };
    const merged = mergeSidebarStatePatch(fromDevice, {
      placeFirst: {
        projectOrder: ["c"],
        workspaceOrderByProject: { p: ["s:3"], q: ["s:9"] },
        childOrder: { "project:p": ["s:3"], "project:q": ["s:9"] },
      },
    });
    const next = applySidebarStatePatch(applySidebarStatePatch(state, merged), fromDevice);
    expect(next.projectOrder).toEqual(["c", "b", "a"]);
    expect(next.workspaceOrderByProject).toEqual({ p: ["s:3", "s:2", "s:1"], q: ["s:9"] });
    // Containers without a saved order follow the flat order, so none is invented for them.
    expect(next.childOrder).toEqual({ "project:p": ["s:3", "s:1", "s:2"] });
    expect(next).not.toHaveProperty("placeFirst");
    // A later whole-list replacement in the same outbox wins; the placement cannot restore "c".
    const replaced = mergeSidebarStatePatch(fromDevice, { projectOrder: ["a", "b"] });
    expect(applySidebarStatePatch(state, replaced).projectOrder).toEqual(["a", "b"]);
  });

  test("omits explicit false flags from collapsed maps after applying a patch while keeping false in merged patches", () => {
    const mergedPatch = mergeSidebarStatePatch(
      { collapsedProjects: { a: true, b: true } },
      { collapsedProjects: { a: false }, collapsedWorkspaceGroups: { g: false } },
    );
    expect(mergedPatch.collapsedProjects).toEqual({ a: false, b: true });

    const initial = applySidebarStatePatch(emptySidebarState(), {
      collapsedProjects: { a: true, b: true },
      collapsedWorkspaceGroups: { g: true },
    });
    const expanded = applySidebarStatePatch(initial, mergedPatch);
    expect(expanded.collapsedProjects).toEqual({ b: true });
    expect(expanded.collapsedWorkspaceGroups).toEqual({});
  });
});

describe("folders that hold threads", () => {
  const place = { serverId: "host", path: "/work/site" };

  test("an older client's folder rename keeps the folder's preferred place", () => {
    const state = applySidebarStatePatch(stateWith([folder("f", null)]), {
      folderPlaces: { f: place },
      startingPlaces: { host: { path: "/work" } },
    });
    // An older client writes the whole folder record back and sends none of the new keys.
    const renamed = applySidebarStatePatch(state, {
      sidebarFolders: { f: { ...folder("f", null), name: "Renamed" } },
    });
    expect(renamed.sidebarFolders?.f?.name).toBe("Renamed");
    expect(renamed.folderPlaces).toEqual({ f: place });
    expect(renamed.startingPlaces).toEqual({ host: { path: "/work" } });
  });

  test("an older client's schema parses a snapshot that carries the new keys", () => {
    const legacy = SidebarStateSchema.omit({
      folderPlaces: true,
      startingPlaces: true,
      folderForward: true,
    });
    const state = stateWith([folder("f", null)], {
      folderPlaces: { f: place },
      startingPlaces: { host: { path: "/work" } },
      folderForward: { gone: null },
    });
    const parsed = legacy.parse(state);
    expect(parsed.sidebarFolders).toEqual(state.sidebarFolders);
    expect(parsed).not.toHaveProperty("folderPlaces");
  });

  test("places merge by key, a null removes one, and limits hold", () => {
    const merged = mergeSidebarStatePatch(
      { folderPlaces: { a: place }, startingPlaces: { host: { path: "/one" } } },
      { folderPlaces: { b: place, a: null }, startingPlaces: { dev: { path: "/two" } } },
    );
    expect(merged.folderPlaces).toEqual({ a: null, b: place });
    expect(merged.startingPlaces).toEqual({ host: { path: "/one" }, dev: { path: "/two" } });
    const state = applySidebarStatePatch(stateWith([folder("a", null), folder("b", null)]), merged);
    expect(state.folderPlaces).toEqual({ b: place });
    const cleared = applySidebarStatePatch(state, { startingPlaces: { host: null } });
    expect(cleared.startingPlaces).toEqual({ dev: { path: "/two" } });
    for (const bad of [
      { folderPlaces: { a: { serverId: "", path: "/x" } } },
      { folderPlaces: { a: { serverId: "s".repeat(201), path: "/x" } } },
      { folderPlaces: { a: { serverId: "host", path: "" } } },
      { startingPlaces: { host: { path: "p".repeat(8193) } } },
    ])
      expect(SidebarStatePatchSchema.safeParse(bad).success).toBe(false);
  });

  // Thread entries belong in `treeOrder`. This shows only that the Host's repair of the scoped
  // folders never drops an entry it does not understand.
  test("removing a folder writes the forward, drops its place and leaves unknown entries", () => {
    const thread = sidebarThreadEntry("host", "t1");
    const state = stateWith([folder("top", null), folder("mid", "top"), folder("leaf", "mid")], {
      childOrder: { "folder:mid": [thread, "folder:leaf"], "folder:leaf": [thread] },
      folderPlaces: { mid: place, top: place },
    });
    const next = applySidebarStatePatch(state, { sidebarFolders: { mid: null } });
    expect(next.folderForward).toEqual({ mid: "top" });
    expect(next.folderPlaces).toEqual({ top: place });
    expect(next.childOrder).toEqual({
      "folder:top": [thread, "folder:leaf"],
      "folder:leaf": [thread],
    });
    const emptied = applySidebarStatePatch(next, { sidebarFolders: { top: null, leaf: null } });
    expect(emptied.folderForward).toEqual({ mid: "top", top: null, leaf: null });
    expect(emptied.folderPlaces).toEqual({});
    expect(emptied.childOrder).toEqual({ root: [thread, thread] });
    // A folder created again under a forwarded id is a folder again, not a forward.
    const again = applySidebarStatePatch(emptied, { sidebarFolders: { top: folder("top", null) } });
    expect(again.folderForward).toEqual({ mid: "top", leaf: null });
  });

  test("a place for a folder that does not exist is not stored", () => {
    const state = applySidebarStatePatch(emptySidebarState(), {
      folderPlaces: { missing: place },
      startingPlaces: { host: { path: "/work" } },
    });
    expect(state.folderPlaces ?? {}).toEqual({});
    expect(state.startingPlaces).toEqual({ host: { path: "/work" } });
  });

  test("a thread shows where its folder's forwards lead, and a loop leads to the top", () => {
    const folders = { top: folder("top", null) };
    expect(resolveForwardedFolder(folders, undefined, "top")).toBe("top");
    expect(resolveForwardedFolder(folders, { a: "b", b: "top" }, "a")).toBe("top");
    expect(resolveForwardedFolder(folders, { a: null }, "a")).toBeNull();
    expect(resolveForwardedFolder(folders, { a: "b", b: "a" }, "a")).toBeNull();
    expect(resolveForwardedFolder(folders, {}, "never-existed")).toBeNull();
  });

  test("thread entries and the folder label round-trip", () => {
    const entry = sidebarThreadEntry("srv:1", "agent-1");
    expect(entry).toBe("thread:srv:1:agent-1");
    expect(parseSidebarThreadEntry(entry)).toEqual({ serverId: "srv:1", threadId: "agent-1" });
    for (const other of ["srv:agent-1", "folder:f", "thread:", "thread::a", "thread:a:"])
      expect(parseSidebarThreadEntry(other)).toBeNull();
    expect(getThreadFolderId({ [THREAD_FOLDER_ID_LABEL]: " f " })).toBe("f");
    for (const labels of [
      null,
      {},
      { [THREAD_FOLDER_ID_LABEL]: "  " },
      { [THREAD_FOLDER_ID_LABEL]: 4 },
    ])
      expect(getThreadFolderId(labels)).toBeNull();
  });
});

describe("the folder sidebar's tree", () => {
  const createdAt = "2026-12-19T00:00:00.000Z";
  const node = (id: string, parentId: string | null = null, name = id) => ({
    id,
    name,
    parentId,
    createdAt,
  });
  const place = { serverId: "host", path: "/work/site" };
  const project = treeFolderIdForProject("host:/work/site");
  const space = treeFolderIdForSpace("host", "w1");
  const setup = {
    host: {
      at: createdAt,
      treeFolders: {
        [project]: node(project, null, "Site"),
        [space]: node(space, project, "Roof"),
      },
      treeOrder: { root: [`folder:${project}`], [`folder:${project}`]: [`folder:${space}`] },
      treePinned: { [space]: true },
      folderPlaces: { [space]: place },
    },
  };
  const afterSetup = () => applySidebarStatePatch(emptySidebarState(), { createIfAbsent: setup });

  test("S1: a set-up sent twice, or from two devices at once, changes nothing the second time", () => {
    const first = afterSetup();
    expect(Object.keys(first.treeFolders ?? {}).sort()).toEqual([project, space].sort());
    expect(first.treeOrder).toEqual(setup.host.treeOrder);
    expect(first.treePinned).toEqual({ [space]: true });
    expect(first.folderPlaces).toEqual({ [space]: place });
    expect(first.treeSetup).toEqual({ host: { at: createdAt } });
    // The owner works in the tree, then a second device sends its own copy of the set-up.
    const used = applySidebarStatePatch(first, {
      treeFolders: { mine: node("mine") },
      treeOrder: { root: ["folder:mine", `folder:${project}`] },
      treePinned: { [space]: null },
      folderPlaces: { [space]: { serverId: "host", path: "/elsewhere" } },
    });
    const late = { host: { ...setup.host, at: "2026-12-20T00:00:00.000Z" } };
    expect(applySidebarStatePatch(used, { createIfAbsent: late })).toEqual(used);
    // Two set-ups merged in one device's outbox still apply once for each daemon.
    const merged = mergeSidebarStatePatch({ createIfAbsent: setup }, { createIfAbsent: late });
    expect(applySidebarStatePatch(emptySidebarState(), merged).treeSetup).toEqual({
      host: { at: "2026-12-20T00:00:00.000Z" },
    });
  });

  test("S1: a daemon not yet covered gets its own set-up, added to what is there", () => {
    const other = treeFolderIdForSpace("dev", "w9");
    const next = applySidebarStatePatch(afterSetup(), {
      createIfAbsent: {
        dev: {
          at: createdAt,
          treeFolders: {
            [project]: node(project, null, "Other name"),
            [other]: node(other, project),
          },
          treeOrder: { [`folder:${project}`]: [`folder:${other}`, `folder:${space}`] },
        },
      },
    });
    expect(next.treeFolders?.[project]?.name).toBe("Site");
    expect(next.treeFolders?.[other]?.parentId).toBe(project);
    expect(next.treeOrder?.[`folder:${project}`]).toEqual([`folder:${space}`, `folder:${other}`]);
    expect(next.treeSetup).toEqual({ host: { at: createdAt }, dev: { at: createdAt } });
  });

  test("S2: a set-up after tidy removed a Space's folder does not make it again", () => {
    const tidied = applySidebarStatePatch(afterSetup(), { treeFolders: { [space]: null } });
    expect(tidied.folderForward).toEqual({ [space]: project });
    expect(tidied.folderPlaces).toEqual({});
    expect(tidied.treePinned).toEqual({});
    const inside = treeFolderIdForSpace("dev", "w2");
    const again = applySidebarStatePatch(tidied, {
      createIfAbsent: {
        dev: {
          at: createdAt,
          // A folder whose planned parent was folded away lands where the forward leads.
          treeFolders: { [space]: node(space, project), [inside]: node(inside, space) },
        },
      },
    });
    expect(Object.keys(again.treeFolders ?? {}).sort()).toEqual([project, inside].sort());
    expect(again.treeFolders?.[inside]?.parentId).toBe(project);
    expect(again.folderForward).toEqual({ [space]: project });
  });

  test("S3: a set-up does not undo a rename made a moment ago on another device", () => {
    const renamed = applySidebarStatePatch(emptySidebarState(), {
      treeFolders: { [project]: node(project, null, "Renamed") },
    });
    const next = applySidebarStatePatch(renamed, { createIfAbsent: setup });
    expect(next.treeFolders?.[project]?.name).toBe("Renamed");
    expect(next.treeFolders?.[space]?.parentId).toBe(project);
  });

  test("S4: a patch from an older app with none of the new keys keeps every tree key", () => {
    const full = applySidebarStatePatch(afterSetup(), {
      treeCollapsed: { [project]: true },
      treeArchived: { [space]: { at: createdAt, threads: ["thread:host:t1"] } },
      sidebarViewMode: "directory",
    });
    const legacy = SidebarStateSchema.pick({ projectOrder: true, workspaceOrderByProject: true });
    expect(legacy.parse(full)).toEqual({ projectOrder: [], workspaceOrderByProject: {} });
    const next = applySidebarStatePatch(full, {
      projectOrder: ["a"],
      sidebarFolders: { old: { ...folder("old", null), name: "Old" } },
    });
    for (const key of [
      "treeFolders",
      "treeOrder",
      "treeCollapsed",
      "treePinned",
      "treeArchived",
      "treeSetup",
      "sidebarViewMode",
      "folderPlaces",
    ] as const) {
      expect(Object.keys(full)).toContain(key);
      expect(next[key]).toEqual(full[key]);
    }
  });

  test("S5: two moves that make a folder its own ancestor are cut, and nothing is lost", () => {
    const state = applySidebarStatePatch(emptySidebarState(), {
      treeFolders: { x: node("x"), y: node("y"), lost: node("lost", "missing") },
      treeOrder: { "folder:x": ["thread:host:t1"], "folder:gone": ["thread:host:t2"] },
    });
    expect(state.treeFolders?.lost?.parentId).toBeNull();
    expect(state.treeOrder).toEqual({ "folder:x": ["thread:host:t1"] });
    const first = applySidebarStatePatch(state, { treeFolders: { x: node("x", "y") } });
    const second = applySidebarStatePatch(first, { treeFolders: { y: node("y", "x") } });
    expect([second.treeFolders?.x?.parentId, second.treeFolders?.y?.parentId]).toEqual(["y", null]);
    expect(second.treeOrder).toEqual({ "folder:x": ["thread:host:t1"] });
    expect(() => applySidebarStatePatch(state, { treeFolders: { x: node("x", "x") } })).toThrow(
      SidebarFolderPatchError,
    );
  });

  test("removing a tree folder moves its contents up and leaves a forward", () => {
    const state = applySidebarStatePatch(afterSetup(), {
      treeOrder: { [`folder:${space}`]: ["thread:host:t1"] },
      treeCollapsed: { [space]: true },
    });
    const next = applySidebarStatePatch(state, { treeFolders: { [project]: null } });
    expect(next.treeFolders?.[space]?.parentId).toBeNull();
    expect(next.treeOrder).toEqual({
      root: [`folder:${space}`],
      [`folder:${space}`]: ["thread:host:t1"],
    });
    expect(next.folderForward).toEqual({ [project]: null });
    expect(next.folderPlaces).toEqual({ [space]: place });
  });

  test("a folder of today's sidebar and a tree folder may share an id", () => {
    const shared = applySidebarStatePatch(stateWith([folder("f", null)]), {
      treeFolders: { f: node("f") },
      folderPlaces: { f: place },
    });
    // Today's folder goes: the tree folder keeps its place and needs no forward.
    const withoutOld = applySidebarStatePatch(shared, { sidebarFolders: { f: null } });
    expect(withoutOld.folderPlaces).toEqual({ f: place });
    expect(withoutOld.folderForward ?? {}).toEqual({});
    // The tree folder is folded away: today's folder keeps the place, and the forward stays.
    const tidied = applySidebarStatePatch(shared, { treeFolders: { f: null } });
    expect(tidied.folderPlaces).toEqual({ f: place });
    expect(tidied.folderForward).toEqual({ f: null });
  });

  test("a thread shows in its own folder, else its Space's, else its Project's, else the top", () => {
    const state = afterSetup();
    const where = (labels: Record<string, unknown> | null, forward = state.folderForward) =>
      resolveThreadTreeFolder({
        labels,
        serverId: "host",
        spaceId: "w1",
        projectKey: "host:/work/site",
        treeFolders: state.treeFolders,
        folderForward: forward,
      });
    expect(where({ [THREAD_FOLDER_ID_LABEL]: project })).toBe(project);
    expect(where(null)).toBe(space);
    // The owner moved it to the top: an empty label is a choice, not a missing one.
    expect(where({ [THREAD_FOLDER_ID_LABEL]: "" })).toBeNull();
    // Its folder was removed to the top: it follows, and does not fall back to its Space.
    expect(where({ [THREAD_FOLDER_ID_LABEL]: "gone" }, { gone: null })).toBeNull();
    expect(where({ [THREAD_FOLDER_ID_LABEL]: "gone" }, { gone: project })).toBe(project);
    // A folder nobody knows, or a loop of forwards, is no answer; the next rule decides.
    expect(where({ [THREAD_FOLDER_ID_LABEL]: "unknown" })).toBe(space);
    expect(where({ [THREAD_FOLDER_ID_LABEL]: "a" }, { a: "b", b: "a" })).toBe(space);
    const tidied = applySidebarStatePatch(state, { treeFolders: { [space]: null } });
    expect(
      resolveThreadTreeFolder({
        labels: null,
        serverId: "host",
        spaceId: "w1",
        projectKey: "host:/work/site",
        treeFolders: tidied.treeFolders,
        folderForward: tidied.folderForward,
      }),
    ).toBe(project);
    expect(
      resolveThreadTreeFolder({
        labels: null,
        serverId: "dev",
        spaceId: "w9",
        projectKey: "none",
        treeFolders: state.treeFolders,
        folderForward: undefined,
      }),
    ).toBeNull();
  });

  test("folder ids made from long keys stay within the id limit and stay distinct", () => {
    const long = "host:/".concat("deep/".repeat(60));
    const ids = [treeFolderIdForProject(long), treeFolderIdForProject(`${long}x`)];
    expect(ids[0]).not.toBe(ids[1]);
    for (const id of ids) expect(id.length).toBeLessThanOrEqual(200);
    expect(treeFolderIdForProject(long)).toBe(ids[0]);
    expect(treeFolderIdForSpace("host", "w1")).toBe("s:host:w1");
    expect(treeFolderIdForProject("host:/work/site")).toBe("p:host:/work/site");
  });
});

describe("what the Host derives can always be read back", () => {
  const createdAt = "2026-12-19T00:00:00.000Z";
  const node = (id: string, parentId: string | null = null) => ({
    id,
    name: id,
    parentId,
    createdAt,
  });
  const threads = (count: number) =>
    Array.from({ length: count }, (_, index) => `thread:h:${index}`);
  const reads = (state: SidebarState) => SidebarStateSchema.safeParse(state).success;

  test("O1: a client's own list over the limit is refused", () => {
    const patch = { treeOrder: { root: threads(SIDEBAR_ORDER_LIMIT + 1) } };
    expect(SidebarStatePatchSchema.safeParse(patch).success).toBe(false);
  });

  test("O2: removing a folder into a full list keeps the list within the limit", () => {
    const tree = applySidebarStatePatch(emptySidebarState(), {
      treeFolders: { f: node("f") },
      treeOrder: {
        root: [...threads(SIDEBAR_ORDER_LIMIT - 1), "folder:f"],
        "folder:f": ["thread:h:x", "thread:h:y"],
      },
    });
    const next = applySidebarStatePatch(tree, { treeFolders: { f: null } });
    expect(next.treeOrder?.root).toHaveLength(SIDEBAR_ORDER_LIMIT);
    expect(next.treeOrder?.root?.at(-1)).toBe("thread:h:x");
    expect(reads(next)).toBe(true);
    // The earlier sidebar's folders are bounded the same way.
    const scoped = applySidebarStatePatch(stateWith([folder("f", null)]), {
      childOrder: {
        root: [...threads(SIDEBAR_ORDER_LIMIT - 1), "folder:f"],
        "folder:f": ["a", "b"],
      },
    });
    expect(reads(applySidebarStatePatch(scoped, { sidebarFolders: { f: null } }))).toBe(true);
  });

  test("O3: a set-up that adds a folder to a full list keeps the list within the limit", () => {
    const full = applySidebarStatePatch(emptySidebarState(), {
      treeOrder: { root: threads(SIDEBAR_ORDER_LIMIT) },
    });
    const next = applySidebarStatePatch(full, {
      createIfAbsent: {
        dev: { at: createdAt, treeFolders: { f: node("f") }, treeOrder: { root: ["folder:f"] } },
      },
    });
    expect(next.treeFolders).toEqual({ f: node("f") });
    expect(next.treeOrder?.root).toHaveLength(SIDEBAR_ORDER_LIMIT);
    expect(reads(next)).toBe(true);
  });

  test("O4: placement into a full list keeps the list within the limit", () => {
    const full = applySidebarStatePatch(emptySidebarState(), {
      projectOrder: threads(SIDEBAR_ORDER_LIMIT),
    });
    const next = applySidebarStatePatch(full, { placeFirst: { projectOrder: ["new"] } });
    expect(next.projectOrder).toHaveLength(SIDEBAR_ORDER_LIMIT);
    expect(next.projectOrder[0]).toBe("new");
  });

  test("O5: a stored file with a list over the limit is read, not refused", () => {
    const state = {
      ...emptySidebarState(),
      treeFolders: { f: node("f") },
      treeOrder: { root: threads(SIDEBAR_ORDER_LIMIT + 5) },
    };
    const read = parseStoredSidebarSnapshot({ revision: 7, state });
    expect(read.revision).toBe(7);
    expect(read.state?.treeOrder?.root).toHaveLength(SIDEBAR_ORDER_LIMIT);
    expect(read.state?.treeFolders).toEqual({ f: node("f") });
    expect(parseStoredSidebarSnapshot({ revision: 0, state: null }).state).toBeNull();
  });

  test("O6: a stored file that is wrong in another way is still refused", () => {
    expect(() =>
      parseStoredSidebarSnapshot({ revision: 1, state: { ...emptySidebarState(), groupMode: 4 } }),
    ).toThrow();
  });

  test("L1: an edit that changes nothing leaves the stored text unchanged", () => {
    const setup = {
      host: {
        at: createdAt,
        treeFolders: { f: node("f") },
        folderPlaces: { f: { serverId: "host", path: "/work" } },
      },
    };
    const saved = applySidebarStatePatch(emptySidebarState(), { createIfAbsent: setup });
    const loaded = SidebarStateSchema.parse(JSON.parse(JSON.stringify(saved)));
    const again = applySidebarStatePatch(loaded, { createIfAbsent: setup });
    expect(JSON.stringify(again)).toBe(JSON.stringify(loaded));
  });

  test("L2: whether a set-up would run is judged as applying the patch judges it", () => {
    const covered = applySidebarStatePatch(emptySidebarState(), {
      createIfAbsent: { host: { at: createdAt, treeFolders: {} } },
    });
    const setup = { host: { at: createdAt, treeFolders: { f: node("f") } } };
    expect(sidebarPatchRunsTreeSetup(covered, { createIfAbsent: setup })).toBe(false);
    // A set-up is applied before the rest of its patch, so a marker edit beside it comes after.
    const cleared = { treeSetup: { host: null }, createIfAbsent: setup };
    expect(sidebarPatchRunsTreeSetup(covered, cleared)).toBe(false);
    const afterClear = applySidebarStatePatch(covered, cleared);
    expect(afterClear.treeFolders).toEqual({});
    expect(afterClear.treeSetup).toEqual({});
    const marked = {
      treeSetup: { host: { at: "2027-01-01T00:00:00.000Z" } },
      createIfAbsent: setup,
    };
    expect(sidebarPatchRunsTreeSetup(emptySidebarState(), marked)).toBe(true);
    const afterMark = applySidebarStatePatch(emptySidebarState(), marked);
    expect(afterMark.treeFolders).toEqual({ f: node("f") });
    expect(afterMark.treeSetup).toEqual({ host: { at: "2027-01-01T00:00:00.000Z" } });
  });

  test("L3: a folder id made from a key with outer whitespace can still be named by a label", () => {
    const id = treeFolderIdForProject("host:/work/site ");
    expect(id).toBe(id.trim());
    expect(id).not.toBe(treeFolderIdForProject("host:/work/site"));
    expect(
      resolveThreadTreeFolder({
        labels: { [THREAD_FOLDER_ID_LABEL]: id },
        serverId: "host",
        treeFolders: { [id]: node(id) },
        folderForward: undefined,
      }),
    ).toBe(id);
  });

  test("L4: a set-up's order for a parent that was folded away goes where that parent went", () => {
    const tidied = applySidebarStatePatch(
      applySidebarStatePatch(emptySidebarState(), {
        treeFolders: { top: node("top"), old: node("old", "top") },
      }),
      { treeFolders: { old: null } },
    );
    const next = applySidebarStatePatch(tidied, {
      createIfAbsent: {
        dev: {
          at: createdAt,
          treeFolders: { a: node("a", "old"), b: node("b", "old") },
          treeOrder: { "folder:old": ["folder:b", "folder:a"] },
        },
      },
    });
    expect(next.treeOrder?.["folder:top"]).toEqual(["folder:b", "folder:a"]);
  });

  test("L5: a folder called constructor is a folder like any other", () => {
    const next = applySidebarStatePatch(emptySidebarState(), {
      createIfAbsent: {
        host: {
          at: createdAt,
          treeFolders: { constructor: node("constructor") },
          folderPlaces: { constructor: { serverId: "host", path: "/work" } },
        },
      },
    });
    expect(Object.keys(next.treeFolders ?? {})).toEqual(["constructor"]);
    expect(Object.keys(next.folderPlaces ?? {})).toEqual(["constructor"]);
    const removed = applySidebarStatePatch(next, { treeFolders: { constructor: null } });
    expect(Object.keys(removed.folderForward ?? {})).toEqual(["constructor"]);
    expect(Object.keys(removed.folderPlaces ?? {})).toEqual([]);
  });

  test("M4: a set-up and the removal of one of its folders, sent as one patch, keep the removal", () => {
    const setup = {
      host: { at: createdAt, treeFolders: { p: node("p"), s: node("s", "p") } },
    };
    const queued = mergeSidebarStatePatch({ createIfAbsent: setup }, { treeFolders: { s: null } });
    const next = applySidebarStatePatch(emptySidebarState(), queued);
    expect(Object.keys(next.treeFolders ?? {})).toEqual(["p"]);
    expect(next.folderForward).toEqual({ s: "p" });
    // A later daemon's set-up does not bring it back either.
    const later = applySidebarStatePatch(next, {
      createIfAbsent: { dev: { at: createdAt, treeFolders: { s: node("s", "p") } } },
    });
    expect(Object.keys(later.treeFolders ?? {})).toEqual(["p"]);
  });
});

// The planner's contract for late and competing writes to the folder sidebar's tree.
describe("late writes, restores and expected removals", () => {
  const createdAt = "2026-12-19T00:00:00.000Z";
  const node = (id: string, parentId: string | null = null, name = id) => ({
    id,
    name,
    parentId,
    createdAt,
  });
  const place = { serverId: "host", path: "/work/site" };
  const setup = {
    host: {
      at: createdAt,
      treeFolders: { p: node("p"), f: node("f", "p") },
      folderPlaces: { f: place },
      treePinned: { f: true },
    },
  };
  const tree = (...folders: ReturnType<typeof node>[]) =>
    applySidebarStatePatch(emptySidebarState(), {
      treeFolders: Object.fromEntries(folders.map((entry) => [entry.id, entry])),
    });

  test("M1a: a set-up and the removal of one of its folders in one patch remove it as an existing folder", () => {
    const next = applySidebarStatePatch(emptySidebarState(), {
      createIfAbsent: setup,
      treeFolders: { f: null },
    });
    expect(Object.keys(next.treeFolders ?? {})).toEqual(["p"]);
    expect(next.folderForward).toEqual({ f: "p" });
    expect(next.folderPlaces).toEqual({});
    expect(next.treePinned).toEqual({});
  });

  test("M1b: the same set-up and removal sent as two patches in order give the same state", () => {
    const one = applySidebarStatePatch(emptySidebarState(), {
      createIfAbsent: setup,
      treeFolders: { f: null },
    });
    const two = applySidebarStatePatch(
      applySidebarStatePatch(emptySidebarState(), { createIfAbsent: setup }),
      { treeFolders: { f: null } },
    );
    expect(one).toEqual(two);
  });

  test("M3a: a whole-record write for a forwarded id without restoreFolders is dropped", () => {
    const removed = applySidebarStatePatch(tree(node("p"), node("f", "p")), {
      treeFolders: { f: null },
    });
    const late = applySidebarStatePatch(removed, {
      treeFolders: { f: node("f", "p", "Renamed late"), other: node("other") },
    });
    expect(Object.keys(late.treeFolders ?? {}).sort()).toEqual(["other", "p"]);
    expect(late.folderForward).toEqual({ f: "p" });
  });

  test("M3b: with restoreFolders the folder is made again and its forward is gone", () => {
    const removed = applySidebarStatePatch(tree(node("p"), node("f", "p")), {
      treeFolders: { f: null },
    });
    const restored = applySidebarStatePatch(removed, {
      treeFolders: { f: node("f", "p") },
      restoreFolders: ["f"],
    });
    expect(restored.treeFolders?.f).toEqual(node("f", "p"));
    expect(restored.folderForward).toEqual({});
    expect(restored).not.toHaveProperty("restoreFolders");
  });

  test("M3c: restoreFolders stripped from a non-owner's patch leaves the write dropped", () => {
    const removed = applySidebarStatePatch(tree(node("f")), { treeFolders: { f: null } });
    // The Host strips the field for anyone but the owner's app; what is left is M3a.
    const { restoreFolders: _stripped, ...asAdmitted } = {
      treeFolders: { f: node("f") },
      restoreFolders: ["f"],
    };
    const late = applySidebarStatePatch(removed, asAdmitted);
    expect(late.treeFolders).toEqual({});
    expect(late.folderForward).toEqual({ f: null });
    // Naming an id restores nothing by itself.
    expect(applySidebarStatePatch(removed, { restoreFolders: ["f"] })).toEqual(removed);
  });

  test("M3d: an edit of name only keeps a newer parentId", () => {
    const moved = applySidebarStatePatch(tree(node("a"), node("b"), node("f", "a")), {
      treeFolders: { f: node("f", "b") },
    });
    const next = applySidebarStatePatch(moved, { treeFolderEdits: { f: { name: "Renamed" } } });
    expect(next.treeFolders?.f).toEqual(node("f", "b", "Renamed"));
  });

  test("M3e: an edit of parentId only keeps a newer name", () => {
    const renamed = applySidebarStatePatch(tree(node("a"), node("b"), node("f", "a")), {
      treeFolders: { f: node("f", "a", "Newer name") },
    });
    const next = applySidebarStatePatch(renamed, { treeFolderEdits: { f: { parentId: "b" } } });
    expect(next.treeFolders?.f).toEqual(node("f", "b", "Newer name"));
    const top = applySidebarStatePatch(next, { treeFolderEdits: { f: { parentId: null } } });
    expect(top.treeFolders?.f).toEqual(node("f", null, "Newer name"));
    // An edit obeys the same repair as a whole-record move.
    const loop = applySidebarStatePatch(tree(node("x"), node("y", "x")), {
      treeFolderEdits: { x: { parentId: "y" } },
    });
    expect(loop.treeFolders?.x?.parentId).toBeNull();
    expect(() =>
      applySidebarStatePatch(tree(node("x")), { treeFolderEdits: { x: { parentId: "x" } } }),
    ).toThrow(SidebarFolderPatchError);
  });

  test("M3f: an edit for an id that does not exist changes nothing and creates nothing", () => {
    const state = tree(node("a"));
    const next = applySidebarStatePatch(state, {
      treeFolderEdits: { ghost: { name: "Ghost", parentId: "a" } },
    });
    expect(next).toEqual(state);
    expect(next).not.toHaveProperty("treeFolderEdits");
  });

  test("M3g: two patches editing different fields of one id, merged, set both fields", () => {
    const merged = mergeSidebarStatePatch(
      { treeFolderEdits: { f: { name: "Renamed" } }, restoreFolders: ["a"] },
      { treeFolderEdits: { f: { parentId: "b" }, g: { name: "G" } }, restoreFolders: ["b", "a"] },
    );
    expect(merged.treeFolderEdits).toEqual({
      f: { name: "Renamed", parentId: "b" },
      g: { name: "G" },
    });
    expect(merged.restoreFolders).toEqual(["a", "b"]);
    const next = applySidebarStatePatch(tree(node("a"), node("b"), node("f", "a")), merged);
    expect(next.treeFolders?.f).toEqual(node("f", "b", "Renamed"));
    // A later whole-record write decides every field, so an earlier edit must not run after it.
    const overwritten = mergeSidebarStatePatch(
      { treeFolderEdits: { f: { name: "Earlier" } } },
      { treeFolders: { f: node("f", "a", "Later") } },
    );
    expect(overwritten.treeFolderEdits).toEqual({});
  });

  describe("a removal that names what the folder is expected to hold", () => {
    const thread = "thread:host:t1";
    const holding = () =>
      applySidebarStatePatch(tree(node("f"), node("child", "f")), {
        treeOrder: { "folder:f": ["folder:child", thread] },
        folderPlaces: { f: place },
        treePinned: { f: true },
      });
    const remove = (state: SidebarState, entries?: string[]) =>
      applySidebarStatePatch(state, {
        treeFolders: { f: null, extra: node("extra") },
        ...(entries ? { removeExpecting: { f: { entries } } } : {}),
      });

    test("H1a: with matching entries the folder is removed", () => {
      const next = remove(holding(), ["folder:child", thread]);
      expect(Object.keys(next.treeFolders ?? {}).sort()).toEqual(["child", "extra"]);
      expect(next.folderForward).toEqual({ f: null });
      expect(next).not.toHaveProperty("removeExpecting");
    });

    test("H1b: the folder gained a child folder not in entries, so it is kept", () => {
      const next = remove(holding(), [thread]);
      expect(Object.keys(next.treeFolders ?? {}).sort()).toEqual(["child", "extra", "f"]);
      expect(next.treeOrder?.["folder:f"]).toEqual(["folder:child", thread]);
      expect(next.folderPlaces).toEqual({ f: place });
      expect(next.treePinned).toEqual({ f: true });
      expect(next.folderForward ?? {}).toEqual({});
    });

    test("H1c: the folder's saved order gained a thread entry not in entries, so it is kept", () => {
      const next = remove(holding(), ["folder:child"]);
      expect(Object.keys(next.treeFolders ?? {}).sort()).toEqual(["child", "extra", "f"]);
    });

    test("H1f: a refused removal keeps the folder's saved order and its place in its parent", () => {
      const state = applySidebarStatePatch(holding(), {
        treeFolders: { before: node("before"), after: node("after") },
        treeOrder: { root: ["folder:before", "folder:f", "folder:after"] },
      });
      // A tidy from a device that did not know of the thread: remove the folder, delete its
      // order, and put its one known child where the folder stood in its parent.
      const next = applySidebarStatePatch(state, {
        treeFolders: { f: null },
        removeExpecting: { f: { entries: ["folder:child"] } },
        treeOrder: {
          "folder:f": null,
          root: ["folder:before", "folder:child", "folder:after"],
          "folder:after": ["thread:host:other"],
        },
      });
      expect(next.treeFolders?.f).toEqual(node("f"));
      expect(next.treeOrder?.["folder:f"]).toEqual(["folder:child", thread]);
      expect(next.treeOrder?.root).toEqual(["folder:before", "folder:f", "folder:after"]);
      // An order edit that has nothing to do with the refused folder still applies.
      expect(next.treeOrder?.["folder:after"]).toEqual(["thread:host:other"]);
    });

    test("H1d: entries names more than the Host knows, and the folder is removed", () => {
      const next = remove(holding(), ["folder:child", thread, "thread:host:gone", "folder:gone"]);
      expect(Object.keys(next.treeFolders ?? {}).sort()).toEqual(["child", "extra"]);
    });

    test("H1e: without removeExpecting the folder is removed as before", () => {
      const next = remove(holding());
      expect(Object.keys(next.treeFolders ?? {}).sort()).toEqual(["child", "extra"]);
      expect(next.treeOrder?.root).toEqual(["folder:child", thread]);
    });
  });

  test("an older app's patch with none of the new fields behaves exactly as before", () => {
    const removed = applySidebarStatePatch(tree(node("p"), node("f", "p")), {
      treeFolders: { f: null },
    });
    expect(removed.treeFolders).toEqual({ p: node("p") });
    expect(removed.folderForward).toEqual({ f: "p" });
    const renamed = applySidebarStatePatch(removed, {
      projectOrder: ["a"],
      treeFolders: { p: node("p", null, "Renamed") },
    });
    expect(renamed.treeFolders).toEqual({ p: node("p", null, "Renamed") });
    expect(renamed.projectOrder).toEqual(["a"]);
    for (const field of ["restoreFolders", "treeFolderEdits", "removeExpecting"])
      expect(Object.keys(renamed)).not.toContain(field);
  });
});
