import { describe, expect, test } from "vitest";
import { THREAD_FOLDER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { MOVE_FAILED, MOVE_INTO_ITSELF, MOVE_TARGET_GONE } from "@/folders-view/dialogs/words";
import type { FolderSidebarActions } from "@/folders-view/model/actions";
import {
  buildFolderTree,
  flattenFolderTree,
  folderViewThreadKey,
  type FolderViewRow,
  type FolderViewThread,
} from "@/folders-view/model/rows";
import {
  EMPTY_TREE_STATE,
  treeFolderEntry,
  type TreeFolder,
  type TreeState,
} from "@/folders-view/model/tree-wire";
import type { SidebarDropPlacement } from "@/sidebar-drop/resolve";
import {
  applyFolderDrop,
  folderDropPlacement,
  folderDropRows,
  planFolderDrop,
  type FolderDrop,
} from "./drop-rules";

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

const KITCHEN = folder("kitchen");
const CABINETS = folder("cabinets", "kitchen");
const ROOF = folder("roof");

function treeOf(folders: TreeFolder[]): TreeState {
  return {
    ...EMPTY_TREE_STATE,
    treeFolders: Object.fromEntries(folders.map((entry) => [entry.id, entry])),
  };
}

/*
 *  kitchen
 *    cabinets
 *      quote      (thread)
 *    tile         (thread)
 *  roof
 *  permit         (thread)
 */
const TREE = treeOf([KITCHEN, CABINETS, ROOF]);
const THREADS = [thread("quote", "cabinets"), thread("tile", "kitchen"), thread("permit", null)];
const BUILT = buildFolderTree({ tree: TREE, threads: THREADS });
const ROWS = flattenFolderTree(BUILT);

function row(key: string): FolderViewRow<FolderViewThread> {
  const found = ROWS.find((candidate) => candidate.key === key);
  if (!found) throw new Error(`no row ${key}`);
  return found;
}

const threadKey = (id: string) => folderViewThreadKey({ serverId: "host", id });
const folderKey = treeFolderEntry;

function between(container: string | null, beforeKey: string | null): SidebarDropPlacement {
  return {
    mode: "between",
    container,
    index: 0,
    depth: 0,
    beforeKey,
    afterKey: null,
    lineBeforeKey: beforeKey,
  };
}

function into(container: string): SidebarDropPlacement {
  return {
    mode: "into",
    container,
    index: 0,
    depth: 1,
    beforeKey: null,
    afterKey: null,
    lineBeforeKey: null,
  };
}

describe("what a drop in the folder sidebar does", () => {
  const cases: {
    name: string;
    dragged: string;
    placement: SidebarDropPlacement;
    parents?: ReadonlyMap<string, string | null>;
    expected: FolderDrop;
  }[] = [
    {
      name: "D1 a thread dropped on a folder is re-filed there, at its end, by a label write",
      dragged: threadKey("permit"),
      placement: into(folderKey("roof")),
      expected: {
        kind: "thread",
        move: {
          thread: { serverId: "host", threadId: "permit" },
          targetFolderId: "roof",
          position: { before: null },
        },
      },
    },
    {
      name: "D2 a thread dropped between rows at the top is filed at the top, before the row below",
      dragged: threadKey("tile"),
      placement: between(null, folderKey("roof")),
      expected: {
        kind: "thread",
        move: {
          thread: { serverId: "host", threadId: "tile" },
          targetFolderId: null,
          position: { before: folderKey("roof") },
        },
      },
    },
    {
      name: "D3 a thread reordered inside its own folder is only arranged there",
      dragged: threadKey("tile"),
      placement: between(folderKey("kitchen"), folderKey("cabinets")),
      expected: {
        kind: "thread",
        move: {
          thread: { serverId: "host", threadId: "tile" },
          targetFolderId: "kitchen",
          position: { before: folderKey("cabinets") },
        },
      },
    },
    {
      name: "D4 a folder dropped on another folder moves there with everything inside",
      dragged: folderKey("cabinets"),
      placement: into(folderKey("roof")),
      expected: {
        kind: "folder",
        move: { folderId: "cabinets", targetFolderId: "roof", position: { before: null } },
      },
    },
    {
      name: "D5 a folder reordered inside its own parent is an arrangement, not refused as the same place",
      dragged: folderKey("roof"),
      placement: between(null, folderKey("kitchen")),
      expected: {
        kind: "folder",
        move: {
          folderId: "roof",
          targetFolderId: null,
          position: { before: folderKey("kitchen") },
        },
      },
    },
    {
      name: "D6 a drop into a folder that is gone by the time it lands is refused with its words",
      dragged: threadKey("permit"),
      placement: into(folderKey("roof")),
      parents: new Map([
        ["kitchen", null],
        ["cabinets", "kitchen"],
      ]),
      expected: { kind: "refused", words: MOVE_TARGET_GONE },
    },
    {
      name: "D7 a folder dropped into a folder that is now inside it is refused with its words",
      dragged: folderKey("kitchen"),
      placement: into(folderKey("roof")),
      parents: new Map<string, string | null>([
        ["kitchen", null],
        ["cabinets", "kitchen"],
        ["roof", "cabinets"],
      ]),
      expected: { kind: "refused", words: MOVE_INTO_ITSELF },
    },
  ];

  test.each(cases)("$name", ({ dragged, placement, parents, expected }) => {
    expect(
      planFolderDrop({ dragged: row(dragged), placement, parents: parents ?? BUILT.parents }),
    ).toEqual(expected);
  });
});

describe("where the existing drop resolver lands a folder-sidebar row", () => {
  const rows = folderDropRows(ROWS);
  function land(activeKey: string, overKey: string, overFraction: number) {
    return folderDropPlacement({
      rows,
      drop: {
        activeKey,
        overKey,
        overFraction,
        pointerX: 0,
        rowContentStartX: 0,
        previousDepth: null,
      },
    });
  }

  test("P1 the middle of a folder takes a thread into it", () => {
    expect(land(threadKey("permit"), folderKey("roof"), 0.5)).toMatchObject({
      mode: "into",
      container: folderKey("roof"),
    });
  });

  test("P2 the middle of a thread never takes anything into it", () => {
    expect(land(folderKey("roof"), threadKey("tile"), 0.5)).toMatchObject({ mode: "between" });
  });

  test("P3 a folder never lands inside itself", () => {
    expect(land(folderKey("kitchen"), threadKey("quote"), 0.5)).toBeNull();
  });

  test("P4 the top of the list is the top level, which a plan reads as no folder", () => {
    const placement = land(threadKey("tile"), folderKey("kitchen"), 0.1);
    expect(placement).not.toBeNull();
    expect(
      planFolderDrop({
        dragged: row(threadKey("tile")),
        placement: placement!,
        parents: BUILT.parents,
      }),
    ).toMatchObject({ kind: "thread", move: { targetFolderId: null } });
  });
});

describe("carrying out a planned drop", () => {
  function fakeActions(results: { moveThread?: () => Promise<void> | null; moveFolder?: boolean }) {
    const calls: string[] = [];
    const actions: Pick<FolderSidebarActions, "moveThread" | "moveFolder"> = {
      moveThread(input) {
        calls.push(`thread ${input.thread.threadId} to ${input.targetFolderId}`);
        return results.moveThread ? results.moveThread() : Promise.resolve();
      },
      moveFolder(input) {
        calls.push(`folder ${input.folderId} to ${input.targetFolderId}`);
        return results.moveFolder ?? true;
      },
    };
    return { actions, calls };
  }
  const threadDrop: FolderDrop = {
    kind: "thread",
    move: { thread: { serverId: "host", threadId: "permit" }, targetFolderId: "roof" },
  };

  test("A1 a refused drop sends nothing and shows its words", async () => {
    const { actions, calls } = fakeActions({});
    await expect(
      applyFolderDrop({ kind: "refused", words: MOVE_TARGET_GONE }, actions),
    ).resolves.toBe(MOVE_TARGET_GONE);
    expect(calls).toEqual([]);
  });

  test("A2 a move that goes through shows nothing", async () => {
    const { actions, calls } = fakeActions({});
    await expect(applyFolderDrop(threadDrop, actions)).resolves.toBeNull();
    expect(calls).toEqual(["thread permit to roof"]);
  });

  test("A3 a label write the daemon refuses says the move could not be made", async () => {
    const { actions } = fakeActions({ moveThread: () => Promise.reject(new Error("refused")) });
    await expect(applyFolderDrop(threadDrop, actions)).resolves.toBe(MOVE_FAILED);
  });

  test("A4 a folder move the model will not build says the move could not be made", async () => {
    const { actions } = fakeActions({ moveFolder: false });
    await expect(
      applyFolderDrop(
        { kind: "folder", move: { folderId: "cabinets", targetFolderId: "roof" } },
        actions,
      ),
    ).resolves.toBe(MOVE_FAILED);
  });
});
