import { describe, expect, test } from "vitest";
import { THREAD_FOLDER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import type { FolderViewThread } from "@/folders-view/model/rows";
import { EMPTY_TREE_STATE, type TreeFolder, type TreeState } from "@/folders-view/model/tree-wire";
import { revealOnOpenPatch } from "./reveal-on-open";

function thread(id: string, folderId: string | null): FolderViewThread {
  return {
    serverId: "host",
    id,
    title: id,
    labels: folderId === null ? {} : { [THREAD_FOLDER_ID_LABEL]: folderId },
    spaceId: null,
    projectKey: null,
    directoryKey: null,
    worktree: false,
    starterId: null,
    archived: false,
  };
}

function folder(id: string, parentId: string | null = null): TreeFolder {
  return { id, name: id, parentId, createdAt: "2026-12-01T00:00:00.000Z" };
}

function treeOf(collapsed: string[]): TreeState {
  return {
    ...EMPTY_TREE_STATE,
    treeFolders: {
      kitchen: folder("kitchen"),
      cabinets: folder("cabinets", "kitchen"),
      roof: folder("roof"),
    },
    treeCollapsed: Object.fromEntries(collapsed.map((id) => [id, true])),
  };
}

const THREADS = [thread("quote", "cabinets"), thread("permit", null)];

describe("what opening a thread does to the folder sidebar", () => {
  const cases: {
    name: string;
    open: { serverId: string; threadId: string } | null;
    collapsed: string[];
    expected: ReturnType<typeof revealOnOpenPatch>;
  }[] = [
    {
      name: "R1 a thread in a closed nested folder opens its folder and the closed folders above",
      open: { serverId: "host", threadId: "quote" },
      collapsed: ["kitchen", "cabinets", "roof"],
      expected: { treeCollapsed: { cabinets: null, kitchen: null } },
    },
    {
      name: "R2 when every folder above is already open, nothing is written",
      open: { serverId: "host", threadId: "quote" },
      collapsed: ["roof"],
      expected: null,
    },
    {
      name: "R3 a thread the list does not hold, such as one on a daemon not loaded, writes nothing",
      open: { serverId: "other-host", threadId: "quote" },
      collapsed: ["kitchen", "cabinets"],
      expected: null,
    },
    {
      name: "R4 with no thread open, nothing is written",
      open: null,
      collapsed: ["kitchen", "cabinets"],
      expected: null,
    },
  ];

  test.each(cases)("$name", ({ open, collapsed, expected }) => {
    expect(revealOnOpenPatch({ open, threads: THREADS, tree: treeOf(collapsed) })).toEqual(
      expected,
    );
  });
});
