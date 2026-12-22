import type { DirectoryMarks } from "./directory-mark";
import type { FolderTree, FolderViewThread } from "./rows";

/** One entry of the collapsed sidebar's rail: a top-level folder. */
export interface FolderRailEntry {
  folderId: string;
  name: string;
  pinned: boolean;
  /** The place whose icon the entry shows; null shows the plain folder icon. */
  placeKey: string | null;
}

/** The rail's entries: the top-level folders in the list's order, each with the icon its row leads with. */
export function folderRailEntries<T extends FolderViewThread>(
  tree: FolderTree<T>,
  marks: DirectoryMarks,
): FolderRailEntry[] {
  const entries: FolderRailEntry[] = [];
  for (const child of tree.children) {
    if (child.kind !== "folder") continue;
    entries.push({
      folderId: child.folder.id,
      name: child.folder.name,
      pinned: child.pinned,
      placeKey: marks.folders.get(child.folder.id) ?? null,
    });
  }
  return entries;
}
