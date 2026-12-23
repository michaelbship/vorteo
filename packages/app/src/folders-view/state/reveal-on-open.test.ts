import { describe, expect, test } from "vitest";
import { THREAD_FOLDER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import type { FolderViewThread } from "@/folders-view/model/rows";
import {
  drawnFolderParents,
  EMPTY_TREE_STATE,
  type TreeFolder,
  type TreeState,
} from "@/folders-view/model/tree-wire";
import { revealOnOpen } from "./reveal-on-open";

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

const QUOTE = { serverId: "host", threadId: "quote" };
const QUOTE_KEY = "thread:host:quote";

describe("what opening a thread does to the folder sidebar", () => {
  const cases: {
    name: string;
    open: { serverId: string; threadId: string } | null;
    collapsed: string[];
    revealed?: string[];
    supported?: boolean;
    setupInFlight?: boolean;
    expected: ReturnType<typeof revealOnOpen>;
  }[] = [
    {
      name: "R1 a thread in a closed nested folder opens its folder and the closed folders above",
      open: QUOTE,
      collapsed: ["kitchen", "cabinets", "roof"],
      expected: {
        remember: QUOTE_KEY,
        patch: { treeCollapsed: { cabinets: null, kitchen: null } },
      },
    },
    {
      name: "R2 when every folder above is already open, nothing is written",
      open: QUOTE,
      collapsed: ["roof"],
      expected: { remember: QUOTE_KEY, patch: null },
    },
    {
      name: "R3 a thread the list does not hold, such as one on a daemon not loaded, writes nothing",
      open: { serverId: "other-host", threadId: "quote" },
      collapsed: ["kitchen", "cabinets"],
      expected: { remember: null, patch: null },
    },
    {
      name: "R4 with no thread open, nothing is written",
      open: null,
      collapsed: ["kitchen", "cabinets"],
      expected: { remember: null, patch: null },
    },
    {
      name: "R5 a thread already revealed is not revealed again, so a folder folded since stays folded",
      open: QUOTE,
      collapsed: ["kitchen"],
      revealed: [QUOTE_KEY],
      expected: { remember: null, patch: null },
    },
    {
      name: "R6 nothing is written while the sidebar's Host does not file threads in folders",
      open: QUOTE,
      collapsed: ["kitchen"],
      supported: false,
      expected: { remember: null, patch: null },
    },
    {
      name: "R7 nothing is written while the folder set-up runs; the reveal waits for it",
      open: QUOTE,
      collapsed: ["kitchen"],
      setupInFlight: true,
      expected: { remember: null, patch: null },
    },
  ];

  test.each(cases)("$name", ({ open, collapsed, revealed, supported, setupInFlight, expected }) => {
    const tree = treeOf(collapsed);
    expect(
      revealOnOpen({
        open,
        threads: THREADS,
        tree,
        parents: drawnFolderParents(tree),
        revealed: new Set(revealed),
        supported: supported ?? true,
        setupInFlight: setupInFlight ?? false,
      }),
    ).toEqual(expected);
  });
});
