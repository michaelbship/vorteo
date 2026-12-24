import { THREAD_FOLDER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { expect, it } from "vitest";
import { NO_OPEN_THREAD, type OpenThread } from "@/components/sidebar/thread-outline-model";
import { buildFolderTree, flattenFolderTree, folderViewThreadKey } from "@/folders-view/model/rows";
import { readTreeState } from "@/folders-view/model/tree-wire";
import { sameFolderSidebarThread, type FolderSidebarThread } from "../state/folder-view-threads";
import { createUnchangedKeeper } from "../state/keep-unchanged";
import { createDrawnRowKeeper, drawFolderRows, type OpenThreadInList } from "./drawn-rows";

/** The folders as every sidebar edit hands them over: all objects new. */
function folders() {
  return readTreeState({
    treeFolders: {
      kitchen: {
        id: "kitchen",
        name: "Kitchen",
        parentId: null,
        createdAt: "2026-12-01T00:00:00Z",
      },
    },
  });
}

/** A thread as every update of the host's agents hands it over: all objects new. */
function thread(id: string, updatedDay: number, title = id): FolderSidebarThread {
  return {
    serverId: "host",
    id,
    title,
    labels: { [THREAD_FOLDER_ID_LABEL]: "kitchen" },
    spaceId: "oak",
    projectKey: "redwood",
    directoryKey: "redwood",
    worktree: false,
    starterId: null,
    archived: false,
    workspaceId: "oak",
    row: {
      agentId: id,
      title,
      state: "running",
      openQuestions: 0,
      enteredAt: new Date(Date.UTC(2026, 11, updatedDay)),
    },
  };
}

/** The list from one update to the next, as the sidebar keeps it. */
function mountedList() {
  const keepThreads = createUnchangedKeeper({
    keyOf: folderViewThreadKey,
    same: sameFolderSidebarThread,
  });
  const keepRows = createDrawnRowKeeper();
  return (
    update: FolderSidebarThread[],
    shown: OpenThread = NO_OPEN_THREAD,
    foldedThreads: Record<string, true> = {},
  ) => {
    const open: OpenThreadInList = {
      selection: { serverId: "host", workspaceId: "oak" },
      thread: shown,
    };
    const tree = buildFolderTree({ tree: folders(), threads: keepThreads(update) });
    return keepRows(
      drawFolderRows({
        rows: flattenFolderTree(tree),
        levelOffset: 0,
        marks: { folders: new Map(), threads: new Set() },
        rollups: new Map([["kitchen", { state: "running", threadCount: update.length }]]),
        projectNames: new Map(),
        workspaceBySpaceKey: new Map(),
        open,
        outlines: false,
        folderMenuFacts: () => ({ hasPlace: false, project: undefined, space: undefined }),
        isPlacedByHand: () => false,
        foldedThreads,
        focusedThread: null,
      }),
    );
  };
}

function changedRows(
  before: ReturnType<ReturnType<typeof mountedList>>,
  after: ReturnType<ReturnType<typeof mountedList>>,
): string[] {
  return after.filter((row) => !before.includes(row)).map((row) => row.key);
}

it("redraws only the row a thread update changes, and none for an update no row shows", () => {
  const list = mountedList();
  const first = list([thread("sink", 1), thread("tiles", 1)]);
  expect(first.map((row) => row.key)).toEqual([
    "folder:kitchen",
    "thread:host:sink",
    "thread:host:tiles",
  ]);

  const worked = list([thread("sink", 2), thread("tiles", 1)]);
  expect(worked).toBe(first);

  const renamed = list([thread("sink", 2, "Sink and tap"), thread("tiles", 1)]);
  expect(changedRows(worked, renamed)).toEqual(["thread:host:sink"]);
});

it("redraws only the threads left and entered when another one opens", () => {
  const list = mountedList();
  const threads = [thread("sink", 1), thread("tiles", 1), thread("paint", 1)];
  const onSink = list(threads, { agentId: "sink", ancestorIds: new Set() });
  const onTiles = list(threads, { agentId: "tiles", ancestorIds: new Set() });
  expect(changedRows(onSink, onTiles)).toEqual(["thread:host:sink", "thread:host:tiles"]);
});

it("redraws a thread that folds over the threads under it, and no other", () => {
  const list = mountedList();
  const threads = [
    thread("sink", 1),
    { ...thread("tap", 1), starterId: "sink" },
    thread("tiles", 1),
  ];
  const open = list(threads);
  const folded = list(threads, NO_OPEN_THREAD, { "thread:host:sink": true });
  expect(changedRows(open, folded)).toEqual(["thread:host:sink"]);
});
