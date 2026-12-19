import type { FolderSidebarActions, ThreadRef } from "@/folders-view/model/actions";
import { parseTreeFolderEntry, type TreeState } from "@/folders-view/model/tree-wire";

export const MOVE_UNDO_MS = 7000;

type MoveTree = Pick<TreeState, "treeFolders">;

export type MovingEntry = { kind: "thread" } | { kind: "folder"; folderId: string };

export interface MoveDestination {
  folderId: string | null;
  name: string;
  depth: number;
}

interface MoveDestinationsInput {
  tree: MoveTree;
  parents: ReadonlyMap<string, string | null>;
  order: (folderId: string | null) => readonly string[];
  moving: MovingEntry;
  search: string;
}

export function moveDestinations(input: MoveDestinationsInput): MoveDestination[] {
  const { tree, parents, order, moving, search } = input;
  const query = search.toLowerCase();
  const destinations: MoveDestination[] = [];
  if (query === "") destinations.push({ folderId: null, name: "Top level", depth: 0 });

  const seen = new Set<string>();
  function walk(parent: string | null, depth: number) {
    for (const entry of order(parent)) {
      const id = parseTreeFolderEntry(entry);
      if (id === null || seen.has(id) || !parents.has(id)) continue;
      if (moving.kind === "folder" && id === moving.folderId) continue;
      const folder = tree.treeFolders[id];
      if (folder === undefined) continue;
      seen.add(id);
      const { name } = folder;
      if (name.toLowerCase().includes(query)) destinations.push({ folderId: id, name, depth });
      walk(id, depth + 1);
    }
  }

  walk(null, 0);
  return destinations;
}

export type MoveRefusal = "same-place" | "target-gone" | "into-itself";

interface CheckMoveInput {
  parents: ReadonlyMap<string, string | null>;
  moving: MovingEntry;
  from: string | null;
  to: string | null;
}

export function checkMove(input: CheckMoveInput): MoveRefusal | null {
  const { parents, moving, from, to } = input;
  if (to !== null && !parents.has(to)) return "target-gone";
  if (moving.kind === "thread") return null;
  if (from === to) return "same-place";

  const seen = new Set<string>();
  let current = to;
  while (current !== null && parents.has(current) && !seen.has(current)) {
    if (current === moving.folderId) return "into-itself";
    seen.add(current);
    current = parents.get(current) ?? null;
  }
  return null;
}

type MoveActionResult = boolean | Promise<void> | null;

// Rejections become a failure outcome so the dialog can keep its single inline message.
export async function settleMove(result: MoveActionResult): Promise<boolean> {
  if (result === null || result === false) return false;
  try {
    await result;
    return true;
  } catch {
    return false;
  }
}

interface PrepareMoveInput extends CheckMoveInput {
  actions: Pick<FolderSidebarActions, "moveFolder" | "moveThread">;
  thread: ThreadRef | null;
}

type PreparedMove =
  | { refusal: MoveRefusal }
  | { refusal: null; apply: () => Promise<boolean>; undo: (() => Promise<boolean>) | null };

export function prepareMove(input: PrepareMoveInput): PreparedMove {
  const refusal = checkMove(input);
  if (refusal !== null) return { refusal };

  async function applyTo(targetFolderId: string | null): Promise<boolean> {
    try {
      if (input.moving.kind === "folder") {
        const { folderId } = input.moving;
        return settleMove(input.actions.moveFolder({ folderId, targetFolderId }));
      }
      if (input.thread === null) return false;
      return settleMove(
        input.actions.moveThread({ thread: input.thread, targetFolderId, chosen: true }),
      );
    } catch {
      // An adapter can throw before it returns an outcome. The dialog and Undo share the refusal.
      return false;
    }
  }

  return {
    refusal: null,
    apply: () => applyTo(input.to),
    // KNOWN-LIMITATION(folder-move-undo-explicit-label): Undo restores the drawn folder as an
    // explicit label. The wire has no way to remove the label and restore filing by rule.
    undo: input.from === input.to ? null : () => applyTo(input.from),
  };
}
