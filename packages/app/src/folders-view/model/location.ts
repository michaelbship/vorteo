import {
  drawnThreadFolderPath,
  type ThreadFilingInput,
  type TreeFolder,
  type TreeState,
} from "./tree-wire";

export interface ThreadLocation {
  /** The folders the thread is drawn under, outermost first. Empty for a thread at the top. */
  folderPath: TreeFolder[];
  /** Where the thread works: its place's key, and whether that is a worktree. */
  directoryKey: string | null;
  worktree: boolean;
}

/**
 * Where a thread is: the folders it is filed under and the place it works in. The two are
 * independent, and a thread's header shows both from this one function. The path is the one the
 * list draws, so the header never names a folder the sidebar does not show.
 */
export function threadLocation(
  thread: ThreadFilingInput & { directoryKey: string | null; worktree: boolean },
  tree: Pick<TreeState, "treeFolders" | "treeArchived" | "folderForward">,
  /** `FolderTree.parents`, when the caller has built the tree already. */
  parents?: ReadonlyMap<string, string | null>,
): ThreadLocation {
  return {
    folderPath: drawnThreadFolderPath(thread, tree, parents).map((id) => tree.treeFolders[id]!),
    directoryKey: thread.directoryKey,
    worktree: thread.worktree,
  };
}
