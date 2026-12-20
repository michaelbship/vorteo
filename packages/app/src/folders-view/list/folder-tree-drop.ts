import { useMemo, useRef } from "react";
import type { DraggableListTreeDrop } from "@/components/draggable-list.types";
import { SIDEBAR_INDENT_UNIT, sidebarIndent } from "@/components/sidebar/indent";
import type { FolderSidebarActions } from "@/folders-view/model/actions";
import type { FolderViewRow, FolderViewThread } from "@/folders-view/model/rows";
import type { SidebarDropPlacement } from "@/sidebar-drop/resolve";
import {
  applyFolderDrop,
  folderDropPlacement,
  folderDropRows,
  planFolderDrop,
  type FolderDrop,
} from "./drop-rules";

interface FolderTreeDropInput<T extends FolderViewThread> {
  rows: readonly FolderViewRow<T>[];
  /** `FolderTree.parents`; read when a row lands, so a drop is judged against the tree then. */
  parents: ReadonlyMap<string, string | null>;
  actions: Pick<FolderSidebarActions, "moveThread" | "moveFolder">;
  /** Hierarchy level of the list's depth-0 rows. */
  baseLevel: number;
  /** Shows why a drop was refused or did not go through. */
  onRefused: (words: string) => void;
}

async function dropAndReport(input: {
  drop: FolderDrop;
  actions: FolderTreeDropInput<FolderViewThread>["actions"];
  onRefused: (words: string) => void;
}): Promise<void> {
  const words = await applyFolderDrop(input.drop, input.actions);
  if (words !== null) input.onRefused(words);
}

/**
 * Binds the folder sidebar's rows to the draggable list's drop by position. The existing
 * sidebar's drag session is left alone: it folds today's folders, which this list does not draw.
 */
export function useFolderTreeDrop<T extends FolderViewThread>(
  input: FolderTreeDropInput<T>,
): DraggableListTreeDrop<FolderViewRow<T>, SidebarDropPlacement> {
  const { rows, baseLevel } = input;
  const latest = useRef(input);
  latest.current = input;
  return useMemo(() => {
    const dropRows = folderDropRows(rows);
    const byKey = new Map(rows.map((row) => [row.key, row]));
    return {
      indentUnit: SIDEBAR_INDENT_UNIT,
      baseInset: sidebarIndent(baseLevel),
      depthOf: (row) => row.depth,
      outside: "cancel",
      resolve: (drop) => folderDropPlacement({ rows: dropRows, drop }),
      onDrop: (activeKey, placement) => {
        const dragged = byKey.get(activeKey);
        if (!dragged) return;
        const { parents, actions, onRefused } = latest.current;
        void dropAndReport({
          drop: planFolderDrop({ dragged, placement, parents }),
          actions,
          onRefused,
        });
      },
      onDragStart: () => {},
      onDragEnd: () => {},
    };
  }, [rows, baseLevel]);
}
