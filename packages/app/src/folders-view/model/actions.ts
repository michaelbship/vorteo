import {
  SIDEBAR_ORDER_LIMIT,
  SidebarFolderPlaceSchema,
  type SidebarFolderPlace,
} from "@getpaseo/protocol/sidebar-state";
import {
  drawnFolderParents,
  treeContainerKey,
  treeFolderEntry,
  treeThreadEntry,
  type ThreadRef,
  type TreeFolder,
  type TreePatch,
  type TreeState,
} from "./tree-wire";

/*
 * What the owner can do to the folder sidebar, as typed actions for the list and the dialogs.
 * Every action is the owner's own: none is offered to an agent as a tool. Each one is a patch
 * built here, so the list and the dialogs never write a tree record themselves.
 */

export type { ThreadRef };

/** Where an entry lands in its container: before a sibling entry, or `null` for the end. */
export type EntryPosition = { before: string | null } | "first";

export interface NewFolderInput {
  /** The folder to make it in; null is the top level. */
  parentId: string | null;
  name: string;
}

export interface MoveFolderInput {
  folderId: string;
  targetFolderId: string | null;
  position?: EntryPosition;
}

export interface MoveThreadInput {
  thread: ThreadRef;
  targetFolderId: string | null;
  position?: EntryPosition;
  /**
   * The owner named the folder (the move picker, a menu item) and did not drag a row. A named
   * choice is written on the thread even when the thread already shows there by rule, so it
   * stays put when folders change later. A drag inside one folder only reorders.
   */
  chosen?: boolean;
}

export interface FolderPinInput {
  folderId: string;
  pinned: boolean;
}

export interface FolderCollapseInput {
  folderId: string;
  collapsed: boolean;
}

export interface FolderSidebarActions {
  /**
   * Makes a folder at the top of its parent and returns its id. Null when nothing is made: the
   * name is blank or longer than a folder name may be, or the parent is not a folder that is
   * drawn.
   */
  newFolder: (input: NewFolderInput) => string | null;
  /** False when nothing changes: the folder is unknown, or the name is blank, too long or the same. */
  renameFolder: (folderId: string, name: string) => boolean;
  /**
   * Takes the folder away as a name. What it held moves up one level; nothing is archived. True
   * means the removal was sent. The Host keeps a folder that holds something this device did not
   * know of, so the folder is gone only once the list no longer draws it.
   */
  removeFolder: (folderId: string) => boolean;
  /** Re-files a folder with everything inside. False when it would land inside itself. */
  moveFolder: (input: MoveFolderInput) => boolean;
  /**
   * Re-files a thread, or reorders it inside its folder. Nothing on disk changes.
   *
   * Returns null when nothing is done: the target is not a folder that is drawn, or the label
   * write was refused before it was sent. Otherwise a promise for the whole move. It resolves
   * once the thread's own daemon has stored the folder label and the order entry is committed;
   * it rejects with the daemon's error, and then no order entry is written, so a failed move
   * leaves the sidebar as it was and the caller can say so.
   */
  moveThread: (input: MoveThreadInput) => Promise<void> | null;
  setFolderPinned: (input: FolderPinInput) => boolean;
  setFolderCollapsed: (input: FolderCollapseInput) => boolean;
  /**
   * A folder's preferred place for new threads; null clears it. It moves and limits nothing.
   * False when nothing is stored: the folder is unknown, or the place is not one the protocol
   * accepts (a blank daemon id, or a path that is blank, too long or holds a NUL).
   */
  setFolderPlace: (folderId: string, place: SidebarFolderPlace | null) => boolean;
}

/** What the actions need from the app. The hooks that supply it live with the stores. */
export interface FolderSidebarPorts {
  tree: () => TreeState;
  /** One container's entries as drawn (`folderTreeEntries`), which a move rewrites. */
  entries: (folderId: string | null) => readonly string[];
  /** The folder a thread is drawn in now; null is the top. */
  folderOfThread: (thread: ThreadRef) => string | null;
  /**
   * The thread's own folder label as stored, untrimmed of meaning: null when it has none (it is
   * filed by rule), an empty string when the owner put it at the top.
   */
  labelOfThread: (thread: ThreadRef) => string | null;
  /** Applies a tree patch on the device and queues it for the Host that keeps the sidebar. */
  commit: (patch: TreePatch) => void;
  /**
   * Writes the thread's folder label on the thread's own daemon; `null` is the top. Returns null
   * when nothing is written (filing is off, or the folder is not one a thread can go in), and
   * otherwise a promise that rejects when the daemon refuses or cannot be reached.
   */
  fileThread: (thread: ThreadRef, folderId: string | null) => Promise<void> | null;
  /** A fresh id: a new folder's, and each structural edit's `editId`. */
  newId: () => string;
  now: () => string;
}

/** The protocol's limits, checked here so an edit the Host would refuse is never written. */
const FOLDER_NAME_MAX_LENGTH = 200;

function isFolderName(name: string): boolean {
  return name.length > 0 && name.length <= FOLDER_NAME_MAX_LENGTH;
}

function placeEntry(
  entries: readonly string[],
  entry: string,
  position: EntryPosition = "first",
): string[] {
  // Dropped before itself: the row stays where it is.
  if (position !== "first" && position.before === entry) return [...entries];
  const rest = entries.filter((existing) => existing !== entry);
  if (position === "first") return [entry, ...rest];
  const index = position.before === null ? -1 : rest.indexOf(position.before);
  return index < 0 ? [...rest, entry] : [...rest.slice(0, index), entry, ...rest.slice(index)];
}

/**
 * A container's saved order after `entry` is placed among the entries that are drawn. The drawn
 * list is not the whole container: threads on a daemon that is not loaded are saved but not
 * drawn. Each such entry keeps its place, straight after the drawn entry it followed, so a move
 * made while a daemon sleeps does not cost that daemon's threads their positions.
 */
function placeInSavedOrder(input: {
  saved: readonly string[];
  drawn: readonly string[];
  entry: string;
  position: EntryPosition | undefined;
}): string[] {
  const placed = placeEntry(input.drawn, input.entry, input.position);
  const shown = new Set(placed);
  const leading: string[] = [];
  const following = new Map<string, string[]>();
  let anchor: string | null = null;
  for (const saved of new Set(input.saved)) {
    if (shown.has(saved)) {
      anchor = saved;
      continue;
    }
    if (anchor === null) leading.push(saved);
    else {
      const after = following.get(anchor) ?? [];
      after.push(saved);
      following.set(anchor, after);
    }
  }
  const order = [...leading];
  for (const entry of placed) order.push(entry, ...(following.get(entry) ?? []));
  return order;
}

/**
 * The destination's saved order with `entry` placed in it, as an arrangement: the Host takes the
 * entry out of any other list itself, so the source's list is never sent. A target already at the
 * protocol's limit keeps its order: the entry is then simply unplaced there, which draws it above
 * the saved order.
 */
function arrangedOrder(input: {
  tree: TreeState;
  entry: string;
  to: string | null;
  targetEntries: readonly string[];
  position: EntryPosition | undefined;
}): NonNullable<TreePatch["treeOrder"]> {
  const targetKey = treeContainerKey(input.to);
  const target = placeInSavedOrder({
    saved: input.tree.treeOrder[targetKey] ?? [],
    drawn: input.targetEntries,
    entry: input.entry,
    position: input.position,
  });
  return target.length <= SIDEBAR_ORDER_LIMIT ? { [targetKey]: target } : {};
}

/**
 * A structural create: the whole record, its `editId`, and its parent's list as a position hint.
 * Null when the folder cannot be made: its name is not valid, or its id is already taken.
 */
export function newFolderPatch(input: {
  tree: TreeState;
  folder: TreeFolder;
  siblingEntries: readonly string[];
  editId: string;
}): TreePatch | null {
  const { tree, folder } = input;
  if (!isFolderName(folder.name)) return null;
  // An id that is a folder, or the forward of a removed one, is never reused.
  if (Object.hasOwn(tree.treeFolders, folder.id) || Object.hasOwn(tree.folderForward, folder.id))
    return null;
  const treeOrder = arrangedOrder({
    tree,
    entry: treeFolderEntry(folder.id),
    to: folder.parentId,
    targetEntries: input.siblingEntries,
    position: "first",
  });
  return { editId: input.editId, treeFolders: { [folder.id]: folder }, treeOrder };
}

/**
 * A rename sets the name alone. The Host ignores it for a folder that no longer exists, so a
 * rename that arrives late never brings a removed folder back or undoes a newer move.
 */
export function renameFolderPatch(
  tree: TreeState,
  folderId: string,
  name: string,
): TreePatch | null {
  const folder = tree.treeFolders[folderId];
  const trimmed = name.trim();
  if (!folder || !isFolderName(trimmed) || trimmed === folder.name) return null;
  return { treeFolderEdits: { [folderId]: { name: trimmed } } };
}

/**
 * Removing a folder says what the folder is believed to hold: every entry this device draws or
 * has saved in it, and every folder it knows inside. The Host moves the contents up, writes the
 * forward and drops the folder's records, but only when the folder holds nothing else; a folder
 * another device has filed into since stays as it is, and the caller sees it is still there.
 */
export function removeFolderPatch(input: {
  tree: TreeState;
  folderId: string;
  drawnEntries: readonly string[];
  editId: string;
}): TreePatch | null {
  const { tree, folderId, drawnEntries } = input;
  if (!tree.treeFolders[folderId]) return null;
  const entries = new Set([...drawnEntries, ...(tree.treeOrder[treeFolderEntry(folderId)] ?? [])]);
  for (const folder of Object.values(tree.treeFolders)) {
    if (folder.parentId === folderId) entries.add(treeFolderEntry(folder.id));
  }
  return {
    editId: input.editId,
    treeFolders: { [folderId]: null },
    removeExpecting: { [folderId]: { entries: [...entries].slice(0, SIDEBAR_ORDER_LIMIT) } },
  };
}

/**
 * A folder that changes parent is a structural move: its `parentId` alone, its `editId`, and the
 * destination's list as a position hint. A folder that stays in its parent is only arranged.
 */
export function moveFolderPatch(input: {
  tree: TreeState;
  folderId: string;
  targetFolderId: string | null;
  targetEntries: readonly string[];
  position?: EntryPosition;
  editId: string;
}): TreePatch | null {
  const { tree, folderId, targetFolderId } = input;
  const parents = drawnFolderParents(tree);
  const folder = tree.treeFolders[folderId];
  if (!folder || !parents.has(folderId)) return null;
  if (targetFolderId !== null) {
    // Only a folder that is drawn is a destination: not one that is archived or unknown.
    if (!parents.has(targetFolderId) || targetFolderId === folderId) return null;
    // A folder never lands inside itself; the Host would cut the loop, so do not offer it.
    let above = parents.get(targetFolderId) ?? null;
    while (above !== null) {
      if (above === folderId) return null;
      above = parents.get(above) ?? null;
    }
  }
  const treeOrder = arrangedOrder({
    tree,
    entry: treeFolderEntry(folderId),
    to: targetFolderId,
    targetEntries: input.targetEntries,
    position: input.position,
  });
  if (folder.parentId === targetFolderId) return { treeOrder };
  // The parent alone, so a move that arrives late never undoes a newer rename.
  return {
    editId: input.editId,
    treeFolderEdits: { [folderId]: { parentId: targetFolderId } },
    treeOrder,
  };
}

export interface ThreadMove {
  /** False when no label is written: the move only changes the thread's position. */
  refile: boolean;
  /** The arrangement of the destination's list, for the Host that keeps the sidebar. */
  patch: TreePatch;
}

export function moveThreadPatch(input: {
  tree: TreeState;
  thread: ThreadRef;
  /** The folder the thread is drawn in, and its own label as stored (null: none). */
  fromFolderId: string | null;
  label: string | null;
  targetFolderId: string | null;
  targetEntries: readonly string[];
  position?: EntryPosition;
  /** The owner named the folder, so the choice is written even if the thread already shows there. */
  chosen?: boolean;
}): ThreadMove | null {
  const { tree, targetFolderId } = input;
  if (targetFolderId !== null && !drawnFolderParents(tree).has(targetFolderId)) return null;
  // The top is stored as an empty label, which is an answer and not "file by rule".
  const alreadySaid = input.label !== null && input.label.trim() === (targetFolderId ?? "");
  const moves = input.fromFolderId !== targetFolderId;
  return {
    refile: !alreadySaid && (moves || input.chosen === true),
    patch: {
      treeOrder: arrangedOrder({
        tree,
        entry: treeThreadEntry(input.thread.serverId, input.thread.threadId),
        to: targetFolderId,
        targetEntries: input.targetEntries,
        position: input.position,
      }),
    },
  };
}

function flagChange(input: {
  tree: TreeState;
  key: "treePinned" | "treeCollapsed";
  folderId: string;
  on: boolean;
}): Record<string, boolean | null> | null {
  const { tree, folderId, on } = input;
  if (!tree.treeFolders[folderId] || (tree[input.key][folderId] === true) === on) return null;
  return { [folderId]: on ? true : null };
}

export function setFolderPinnedPatch(tree: TreeState, input: FolderPinInput): TreePatch | null {
  const treePinned = flagChange({
    tree,
    key: "treePinned",
    folderId: input.folderId,
    on: input.pinned,
  });
  return treePinned ? { treePinned } : null;
}

export function setFolderCollapsedPatch(
  tree: TreeState,
  input: FolderCollapseInput,
): TreePatch | null {
  const treeCollapsed = flagChange({
    tree,
    key: "treeCollapsed",
    folderId: input.folderId,
    on: input.collapsed,
  });
  return treeCollapsed ? { treeCollapsed } : null;
}

/**
 * The one setter for a folder's preferred place. Null when nothing is stored: the folder is not
 * in the tree, there is no place to clear, or the place is not one the protocol's schema accepts.
 * A daemon id or a path made only of spaces, or a path holding a NUL, names no directory.
 */
export function setFolderPlacePatch(
  tree: TreeState,
  folderId: string,
  place: SidebarFolderPlace | null,
): TreePatch | null {
  if (!tree.treeFolders[folderId]) return null;
  if (place === null)
    return tree.folderPlaces[folderId] ? { folderPlaces: { [folderId]: null } } : null;
  const parsed = SidebarFolderPlaceSchema.safeParse(place);
  if (!parsed.success) return null;
  const { serverId, path } = parsed.data;
  if (serverId.trim() === "" || path.trim() === "" || path.includes("\0")) return null;
  return { folderPlaces: { [folderId]: parsed.data } };
}

/** The actions over a set of ports. Each says whether it changed anything. */
export function createFolderSidebarActions(ports: FolderSidebarPorts): FolderSidebarActions {
  function commit(patch: TreePatch | null): boolean {
    if (patch) ports.commit(patch);
    return patch !== null;
  }
  return {
    newFolder({ parentId, name }) {
      const tree = ports.tree();
      if (parentId !== null && !drawnFolderParents(tree).has(parentId)) return null;
      const folder = { id: ports.newId(), name: name.trim(), parentId, createdAt: ports.now() };
      const patch = newFolderPatch({
        tree,
        folder,
        siblingEntries: ports.entries(parentId),
        editId: ports.newId(),
      });
      return commit(patch) ? folder.id : null;
    },
    renameFolder: (folderId, name) => commit(renameFolderPatch(ports.tree(), folderId, name)),
    removeFolder: (folderId) =>
      commit(
        removeFolderPatch({
          tree: ports.tree(),
          folderId,
          drawnEntries: ports.entries(folderId),
          editId: ports.newId(),
        }),
      ),
    moveFolder: ({ folderId, targetFolderId, position }) =>
      commit(
        moveFolderPatch({
          tree: ports.tree(),
          folderId,
          targetFolderId,
          targetEntries: ports.entries(targetFolderId),
          position,
          editId: ports.newId(),
        }),
      ),
    moveThread({ thread, targetFolderId, position, chosen }) {
      const fromFolderId = ports.folderOfThread(thread);
      const label = ports.labelOfThread(thread);
      // Planned again after the label write, from the tree as it is then.
      function plan(): ThreadMove | null {
        return moveThreadPatch({
          tree: ports.tree(),
          thread,
          fromFolderId,
          label,
          targetFolderId,
          targetEntries: ports.entries(targetFolderId),
          position,
          chosen,
        });
      }
      const move = plan();
      if (!move) return null;
      if (!move.refile) {
        ports.commit(move.patch);
        return Promise.resolve();
      }
      const write = ports.fileThread(thread, targetFolderId);
      if (write === null) return null;
      // The label decides where the thread shows; the order entry only says where in the folder.
      // So the order follows a stored label and is never written for a move that did not happen.
      return (async () => {
        await write;
        const settled = plan();
        if (settled) ports.commit(settled.patch);
      })();
    },
    setFolderPinned: (input) => commit(setFolderPinnedPatch(ports.tree(), input)),
    setFolderCollapsed: (input) => commit(setFolderCollapsedPatch(ports.tree(), input)),
    setFolderPlace: (folderId, place) => commit(setFolderPlacePatch(ports.tree(), folderId, place)),
  };
}
