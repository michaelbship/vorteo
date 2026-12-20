import type { DraggableTreeDropInput } from "@/components/draggable-list.types";
import { checkMove, settleMove } from "@/folders-view/dialogs/move-policy";
import { MOVE_FAILED, MOVE_INTO_ITSELF, MOVE_TARGET_GONE } from "@/folders-view/dialogs/words";
import type {
  FolderSidebarActions,
  MoveFolderInput,
  MoveThreadInput,
} from "@/folders-view/model/actions";
import type { FolderViewRow, FolderViewThread } from "@/folders-view/model/rows";
import { parseTreeFolderEntry } from "@/folders-view/model/tree-wire";
import {
  resolveSidebarDrop,
  type SidebarDropPlacement,
  type SidebarDropRow,
  type SidebarDropTop,
} from "@/sidebar-drop/resolve";

/*
 * Dragging in the folder sidebar uses the existing sidebar's drop resolver unchanged. Its rows
 * are described in that resolver's terms: every folder is a project folder and every thread a
 * workspace, all inside one stand-in project that is the folder sidebar's top level. Its type
 * rules then say what the tree needs: folders and threads go into folders or the top, nothing
 * goes into a thread, and a folder never lands inside itself.
 */
const FOLDER_SIDEBAR_TOP = "folder-sidebar-top";

const FOLDER_DROP_TOP: SidebarDropTop = {
  key: FOLDER_SIDEBAR_TOP,
  kind: "project",
  projectKey: FOLDER_SIDEBAR_TOP,
  section: null,
};

export function folderDropRows<T extends FolderViewThread>(
  rows: readonly FolderViewRow<T>[],
): SidebarDropRow[] {
  return rows.map((row) => ({
    key: row.key,
    kind: row.kind === "folder" ? "projectFolder" : "workspace",
    depth: row.depth,
    expanded: row.kind === "folder" && !row.node.collapsed,
    projectKey: FOLDER_SIDEBAR_TOP,
    section: null,
  }));
}

/** Where a dragged row would land, or null when it lands nowhere new. */
export function folderDropPlacement(input: {
  rows: readonly SidebarDropRow[];
  drop: DraggableTreeDropInput;
}): SidebarDropPlacement | null {
  const { rows, drop } = input;
  const row = rows.find((candidate) => candidate.key === drop.activeKey);
  if (row?.kind !== "projectFolder" && row?.kind !== "workspace") return null;
  return resolveSidebarDrop({
    rows,
    top: FOLDER_DROP_TOP,
    dragged: { key: row.key, kind: row.kind, projectKey: FOLDER_SIDEBAR_TOP, section: null },
    overKey: drop.overKey,
    overFraction: drop.overFraction,
    pointerX: drop.pointerX,
    rowContentStartX: drop.rowContentStartX,
    previousDepth: drop.previousDepth,
  });
}

/** A drop as one of the owner's moves, or the words that say why it is refused. */
export type FolderDrop =
  | { kind: "thread"; move: MoveThreadInput }
  | { kind: "folder"; move: MoveFolderInput }
  | { kind: "refused"; words: string };

const REFUSAL_WORDS = {
  "target-gone": MOVE_TARGET_GONE,
  "into-itself": MOVE_INTO_ITSELF,
} as const;

/**
 * What a drop does, judged against the tree as it is when the row lands, which may have changed
 * while it was dragged. A thread dropped in another folder is re-filed by its label and then
 * placed; a thread or folder dropped in its own container is only arranged; a folder dropped in
 * another folder is a structural move. A drag never says "chosen": it files a thread only when
 * the thread lands somewhere else.
 */
export function planFolderDrop<T extends FolderViewThread>(input: {
  dragged: FolderViewRow<T>;
  placement: SidebarDropPlacement;
  /** `FolderTree.parents` of the tree as it is now. */
  parents: ReadonlyMap<string, string | null>;
}): FolderDrop {
  const { dragged, placement, parents } = input;
  const to =
    placement.container === FOLDER_SIDEBAR_TOP || placement.container === null
      ? null
      : parseTreeFolderEntry(placement.container);
  const position = { before: placement.beforeKey };
  if (dragged.kind === "thread") {
    const { thread, folderId } = dragged.node;
    const refusal = checkMove({ parents, moving: { kind: "thread" }, from: folderId, to });
    if (refusal === "target-gone") return { kind: "refused", words: REFUSAL_WORDS[refusal] };
    return {
      kind: "thread",
      move: {
        thread: { serverId: thread.serverId, threadId: thread.id },
        targetFolderId: to,
        position,
      },
    };
  }
  const folderId = dragged.node.folder.id;
  const refusal = checkMove({
    parents,
    moving: { kind: "folder", folderId },
    from: parents.get(folderId) ?? null,
    to,
  });
  // In a drag, landing in the same parent is a reorder, not a move to refuse.
  if (refusal === "target-gone" || refusal === "into-itself") {
    return { kind: "refused", words: REFUSAL_WORDS[refusal] };
  }
  return { kind: "folder", move: { folderId, targetFolderId: to, position } };
}

/** Carries out a planned drop. Resolves to the words to show the owner, or null when it went through. */
export async function applyFolderDrop(
  drop: FolderDrop,
  actions: Pick<FolderSidebarActions, "moveThread" | "moveFolder">,
): Promise<string | null> {
  if (drop.kind === "refused") return drop.words;
  const moved =
    drop.kind === "thread"
      ? await settleMove(actions.moveThread(drop.move))
      : await settleMove(actions.moveFolder(drop.move));
  return moved ? null : MOVE_FAILED;
}
