import type { FolderSidebarActions } from "@/folders-view/model/actions";
import type { TreeFolder, TreeState } from "@/folders-view/model/tree-wire";
import type { PlaceDirectory } from "./set-place-dialog";

export type FolderMenuItemId =
  | "focus"
  | "project-settings"
  | "rename"
  | "move"
  | "pin"
  | "unpin"
  | "set-place"
  | "clear-place"
  | "remove";

interface FolderMenuInput {
  pinned: boolean;
  hasPlace: boolean;
  /** The folder can be focused: it is not already the focused top of the list. */
  canFocus: boolean;
  /** The folder is a Project's own folder whose settings can open, as today's project row offers. */
  projectSettings?: boolean;
}

export function folderMenuItems(input: FolderMenuInput): FolderMenuItemId[] {
  const items: FolderMenuItemId[] = input.canFocus ? ["focus"] : [];
  if (input.projectSettings) items.push("project-settings");
  items.push("rename", "move", input.pinned ? "unpin" : "pin", "set-place");
  if (input.hasPlace) items.push("clear-place");
  items.push("remove");
  return items;
}

/**
 * The menu's Remove: asks first, and ignores further presses while that question is open, so two
 * quick presses never stack two confirmations or send two removals.
 */
export function guardFolderRemoval(input: {
  confirm: () => Promise<boolean>;
  remove: () => boolean;
  onFailed: () => void;
}): () => Promise<void> {
  let asking = false;
  return async () => {
    if (asking) return;
    asking = true;
    try {
      if ((await input.confirm()) && !input.remove()) input.onFailed();
    } finally {
      asking = false;
    }
  };
}

export function submitFolderRename(input: {
  folder: TreeFolder;
  typed: string;
  renameFolder: FolderSidebarActions["renameFolder"];
}): "close" | "failed" {
  const name = input.typed.trim();
  // Only spaces were added: nothing to save, and nothing went wrong.
  if (name === input.folder.name) return "close";
  return input.renameFolder(input.folder.id, name) ? "close" : "failed";
}

type FolderPlace = TreeState["folderPlaces"][string];

export interface PlaceOption {
  id: string;
  value: string;
  label: string;
  directory: PlaceDirectory;
}

export function placeKey(place: FolderPlace): string {
  return JSON.stringify([place.serverId, place.path]);
}

function placeOption(directory: PlaceDirectory): PlaceOption {
  const id = placeKey(directory);
  return { id, value: id, label: directory.label, directory };
}

/**
 * The places a folder can prefer. A stored place that is no longer listed, such as a directory
 * whose Space was archived, comes first under its path, so the field shows what is stored.
 */
export function placeOptions(
  directories: readonly PlaceDirectory[],
  current: FolderPlace | null,
): PlaceOption[] {
  const options = directories.map(placeOption);
  if (current === null || options.some((option) => option.id === placeKey(current))) return options;
  return [placeOption({ ...current, label: current.path }), ...options];
}
