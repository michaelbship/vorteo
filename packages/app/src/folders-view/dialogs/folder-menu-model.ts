export type FolderMenuItemId =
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
}

export function folderMenuItems(input: FolderMenuInput): FolderMenuItemId[] {
  const items: FolderMenuItemId[] = ["rename", "move", input.pinned ? "unpin" : "pin", "set-place"];
  if (input.hasPlace) items.push("clear-place");
  items.push("remove");
  return items;
}
