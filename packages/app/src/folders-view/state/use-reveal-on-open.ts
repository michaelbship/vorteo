import { useEffect, useRef } from "react";
import { threadsBelow, type FolderTree, type FolderViewThread } from "@/folders-view/model/rows";
import { treeThreadEntry, type TreeState } from "@/folders-view/model/tree-wire";
import { getFocusedAgentId } from "@/plugins/command-center/context";
import { commitSidebarPatch } from "@/sidebar-state/local";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { revealOnOpenPatch } from "./reveal-on-open";

/** The thread in the open workspace's focused tab, as `serverId` and agent id; null when none. */
function useOpenThread(): { serverId: string; threadId: string } | null {
  const selection = useActiveWorkspaceSelection();
  const workspaceKey = selection ? buildWorkspaceTabPersistenceKey(selection) : null;
  const agentId = useWorkspaceLayoutStore((state) =>
    getFocusedAgentId(
      workspaceKey === null ? null : (state.layoutByWorkspace[workspaceKey] ?? null),
    ),
  );
  if (selection === null || agentId === null) return null;
  return { serverId: selection.serverId, threadId: agentId };
}

/**
 * Opens the folders above a thread when it opens, however it was opened: a sidebar row, a
 * question, a link or the restore at start. Each opening reveals once, when the list first holds
 * the thread, so folding its folder afterwards is left alone. Nothing is written while the
 * folder set-up is still running, or when the thread already shows.
 */
export function useRevealOnOpen<T extends FolderViewThread>(input: {
  tree: FolderTree<T>;
  treeState: TreeState;
  setupInFlight: boolean;
}): void {
  const open = useOpenThread();
  const openKey = open === null ? null : treeThreadEntry(open.serverId, open.threadId);
  const holdsOpen = openKey !== null && input.tree.folderOfThread.has(openKey);
  const latest = useRef(input);
  latest.current = input;
  const revealedKey = useRef<string | null>(null);
  const serverId = open?.serverId ?? null;
  const threadId = open?.threadId ?? null;

  useEffect(() => {
    if (openKey === null) {
      revealedKey.current = null;
      return;
    }
    const isWaiting = !holdsOpen || input.setupInFlight;
    if (revealedKey.current === openKey || isWaiting || serverId === null || threadId === null) {
      return;
    }
    revealedKey.current = openKey;
    const { tree, treeState } = latest.current;
    const patch = revealOnOpenPatch({
      open: { serverId, threadId },
      threads: threadsBelow(tree),
      tree: treeState,
    });
    if (patch) commitSidebarPatch(patch);
  }, [openKey, holdsOpen, input.setupInFlight, serverId, threadId]);
}
