import {
  drawnThreadFolderPath,
  type ThreadFilingInput,
  type TreePatch,
  type TreeState,
} from "./tree-wire";

type RevealTree = Pick<
  TreeState,
  "treeFolders" | "treeArchived" | "folderForward" | "treeCollapsed"
>;

/**
 * The collapsed folders to open so that a thread shows: its own folder and the folders above it,
 * as the list draws them, nearest first. Opening a thread or a question reveals it this way.
 * Nothing else is closed, no folder is focused, and a folder that is not drawn is never opened.
 */
export function foldersToReveal(
  thread: ThreadFilingInput,
  tree: RevealTree,
  /** `FolderTree.parents`, when the caller has built the tree already. */
  parents?: ReadonlyMap<string, string | null>,
): string[] {
  return drawnThreadFolderPath(thread, tree, parents)
    .toReversed()
    .filter((id) => tree.treeCollapsed[id] === true);
}

/** The patch that opens those folders, or null when the thread already shows. */
export function revealThreadPatch(thread: ThreadFilingInput, tree: RevealTree): TreePatch | null {
  const folderIds = foldersToReveal(thread, tree);
  if (folderIds.length === 0) return null;
  return { treeCollapsed: Object.fromEntries(folderIds.map((id) => [id, null])) };
}
