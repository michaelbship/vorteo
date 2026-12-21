import type { SidebarFolder } from "@getpaseo/protocol/sidebar-state";
import type {
  SidebarFocusProject,
  SidebarFocusTarget,
  SidebarFocusWorld,
} from "@/sidebar-focus/model";
import {
  flattenFolderTree,
  type FolderTree,
  type FolderViewRow,
  type FolderViewThread,
} from "./rows";
import { treeFolderIdForProject } from "./tree-wire";

/**
 * The folder sidebar described in the existing Focus rules' own terms, so the one Focus store,
 * its fallback and its breadcrumb work unchanged. Every drawn folder is a top-level folder of
 * that model with its drawn parent, so it is listed while drawn, its parent is the folder it is
 * drawn in, and a removed folder falls back to the nearest one still drawn. A Project focused
 * from today's rows or the compact rail is the folder the set-up made for it.
 */
export function folderFocusWorld<T extends FolderViewThread>(
  tree: FolderTree<T>,
  /** The sidebar's Project keys and names, as the set-up keyed each Project's folder. */
  projectNames: ReadonlyMap<string, string>,
): SidebarFocusWorld {
  const folders: Record<string, SidebarFolder> = {};
  for (const [id, parentId] of tree.parents) {
    const node = tree.folders.get(id);
    if (!node) continue;
    const { name, createdAt } = node.folder;
    folders[id] = { id, name, parentId, scope: { kind: "root" }, createdAt };
  }
  const projects = new Map<string, SidebarFocusProject>();
  const itemFolder: Record<string, string> = {};
  for (const key of projectNames.keys()) {
    const folderId = treeFolderIdForProject(key);
    const node = tree.folders.get(folderId);
    if (!node || !tree.parents.has(folderId)) continue;
    projects.set(key, { name: node.folder.name, sections: [] });
    const parent = tree.parents.get(folderId) ?? null;
    if (parent !== null) itemFolder[key] = parent;
  }
  return { folders, itemFolder, projects, hiddenFolderIds: new Set() };
}

/** The folder a focus shows: the focused folder, or a focused Project's folder; null for none. */
export function focusedFolderId(target: SidebarFocusTarget | null): string | null {
  if (target?.kind === "folder") return target.folderId;
  if (target?.kind === "project") return treeFolderIdForProject(target.projectKey);
  return null;
}

/**
 * What the list shows while a folder is focused: only what lies below it, its children at depth
 * 0, and open even when the folder itself is folded, as the existing focus shows a folder. Null
 * when nothing is focused, so the caller draws the whole list.
 */
export function focusedFolderRows<T extends FolderViewThread>(
  tree: FolderTree<T>,
  folderId: string | null,
): FolderViewRow<T>[] | null {
  if (folderId === null) return null;
  const node = tree.folders.get(folderId);
  return node ? flattenFolderTree({ ...tree, children: node.children }) : [];
}
