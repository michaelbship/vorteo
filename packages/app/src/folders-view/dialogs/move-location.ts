import { getThreadFolderLabel } from "@getpaseo/protocol/agent-labels";
import type { ThreadRef } from "@/folders-view/model/actions";
import { drawnFolderParents, readTreeState } from "@/folders-view/model/tree-wire";
import { useSidebarFolderStore } from "@/sidebar-folders/store";
import { useSessionStore } from "@/stores/session-store";
import type { MovingEntry } from "./move-policy";

/**
 * Where a moved entry is now, read from the stores when it is asked, so an Undo pressed seconds
 * later sees moves made since. A folder's place is its drawn parent; a thread's is the folder its
 * stored label names, since a move from the picker always writes that label.
 */
export function liveMovePlace(
  moving: MovingEntry,
  thread: ThreadRef | null,
): string | null | undefined {
  if (moving.kind === "folder") {
    const parents = drawnFolderParents(readTreeState(useSidebarFolderStore.getState()));
    return parents.has(moving.folderId) ? (parents.get(moving.folderId) ?? null) : undefined;
  }
  if (thread === null) return undefined;
  const agent = useSessionStore.getState().sessions[thread.serverId]?.agents.get(thread.threadId);
  const label = getThreadFolderLabel(agent?.labels);
  if (label === undefined) return undefined;
  return label === "" ? null : label;
}
