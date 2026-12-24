import { expect, it } from "vitest";
import { closeFolderRequestsUnless, useFolderSidebarRequest } from "./folder-requests";
import { isFolderDialogHostDrawn, registerFolderDialogHost } from "./folder-dialog-presence";
import { buildFolderTree, type FolderViewThread } from "@/folders-view/model/rows";
import { EMPTY_TREE_STATE } from "@/folders-view/model/tree-wire";
import {
  isTidyReady,
  newFolderParentGone,
  placeDirectories,
  railFolderChoice,
  threadIsDrawn,
  tidyBlock,
  type PlaceSource,
} from "./controls-model";

const READY: Parameters<typeof isTidyReady>[0] = {
  filtersActive: false,
  setupInFlight: false,
  tidyRunning: false,
  authorityReady: true,
  configured: ["host", "dev"],
  setUp: ["host", "dev"],
  online: new Set(["host", "dev"]),
  loaded: { host: true, dev: true },
};

it("tidy waits for every configured daemon, the sidebar's Host and a set-up tree", () => {
  expect(isTidyReady(READY)).toBe(true);
  // A configured daemon that holds threads but was never set up is offline, and is named.
  expect(isTidyReady({ ...READY, setUp: ["host"], online: new Set(["host"]) })).toBe(false);
  expect(tidyBlock({ ...READY, setUp: ["host"], online: new Set(["host"]) })).toEqual({
    kind: "daemons-offline",
    serverIds: ["dev"],
  });
  // The sidebar's Host is offline, so it could neither take nor answer a fold.
  expect(isTidyReady({ ...READY, authorityReady: false })).toBe(false);
  // No daemon is set up yet: there is no whole list to decide from.
  expect(isTidyReady({ ...READY, configured: [], setUp: [], online: new Set() })).toBe(false);
  // A tidy still settling holds the next one.
  expect(isTidyReady({ ...READY, tidyRunning: true })).toBe(false);
  // A retired installation container left in treeSetup or configured never blocks tidy.
  expect(
    tidyBlock({
      ...READY,
      configured: ["host"],
      setUp: ["host", "dev"],
      retired: new Set(["dev"]),
      online: new Set(["host"]),
      loaded: { host: true },
    }),
  ).toBeNull();
});

function entry(serverId: string, path: string, label: string): PlaceSource {
  return { serverId, workspaceDirectory: path, workspaceDirectoryLabel: label };
}

it("places skip a blank directory and name the daemon when two share a label", () => {
  const entries = new Map([
    ["a", entry("host", "/work/vorteo", "vorteo")],
    ["b", entry("dev", "/srv/vorteo", "vorteo")],
    ["c", entry("host", "", "")],
    ["d", entry("host", "/work/homes", "homes")],
  ]);
  const labels: Record<string, string> = { host: "Studio", dev: "Lab" };
  expect(placeDirectories(entries, (serverId) => labels[serverId] ?? serverId)).toEqual([
    { serverId: "host", path: "/work/homes", label: "homes" },
    { serverId: "dev", path: "/srv/vorteo", label: "vorteo (Lab)" },
    { serverId: "host", path: "/work/vorteo", label: "vorteo (Studio)" },
  ]);
});

function thread(id: string): FolderViewThread {
  return {
    serverId: "host",
    id,
    title: id,
    labels: {},
    spaceId: null,
    projectKey: null,
    directoryKey: null,
    worktree: false,
    starterId: null,
    archived: false,
  };
}

it("a dialog's thread or parent folder that is gone closes the dialog", () => {
  const tree = buildFolderTree({ tree: EMPTY_TREE_STATE, threads: [thread("t1")] });
  expect(threadIsDrawn(tree, { serverId: "host", threadId: "t1" })).toBe(true);
  expect(threadIsDrawn(tree, { serverId: "host", threadId: "archived" })).toBe(false);
  expect(newFolderParentGone(null, EMPTY_TREE_STATE)).toBe(false);
  expect(newFolderParentGone("removed", EMPTY_TREE_STATE)).toBe(true);
});

it("M3: a dialog asked for while the folder sidebar was shown is closed once it is not", () => {
  useFolderSidebarRequest.getState().open({ kind: "tidy" });
  closeFolderRequestsUnless(true);
  expect(useFolderSidebarRequest.getState().request).toEqual({ kind: "tidy" });
  // The Host stopped filing threads: today's sidebar is drawn, and no folder dialog may come back.
  closeFolderRequestsUnless(false);
  expect(useFolderSidebarRequest.getState().request).toBeNull();
});

it("H2: Settings' tidy is offered only while a folder dialog host is drawn, and two hosts count once each", () => {
  expect(isFolderDialogHostDrawn()).toBe(false);
  const first = registerFolderDialogHost();
  const second = registerFolderDialogHost();
  first();
  // A host that goes twice does not hide the other.
  first();
  expect(isFolderDialogHostDrawn()).toBe(true);
  second();
  expect(isFolderDialogHostDrawn()).toBe(false);
});

it("M2: a rail folder opens only where the sidebar can expand, and leaves By directory first", () => {
  expect(railFolderChoice({ canExpand: false, viewMode: "directory" })).toEqual({
    open: false,
    showFolders: false,
  });
  expect(railFolderChoice({ canExpand: true, viewMode: "directory" })).toEqual({
    open: true,
    showFolders: true,
  });
  expect(railFolderChoice({ canExpand: true, viewMode: "folders" })).toEqual({
    open: true,
    showFolders: false,
  });
});
