import { revealThreadPatch } from "@/folders-view/model/reveal";
import type { FolderViewThread } from "@/folders-view/model/rows";
import type { ThreadRef, TreePatch, TreeState } from "@/folders-view/model/tree-wire";

/**
 * The folders to open when a thread opens, as one collapse patch; null when the thread already
 * shows or is not one this list holds. Writing nothing then keeps an open thread from sending a
 * patch to the Host on every visit.
 */
export function revealOnOpenPatch(input: {
  open: ThreadRef | null;
  threads: readonly FolderViewThread[];
  tree: TreeState;
}): TreePatch | null {
  const { open, threads, tree } = input;
  if (open === null) return null;
  const thread = threads.find(
    (candidate) => candidate.serverId === open.serverId && candidate.id === open.threadId,
  );
  return thread ? revealThreadPatch(thread, tree) : null;
}
