import type { SidebarFolderPlace } from "@getpaseo/protocol/sidebar-state";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/shallow";
import { startFromFolder, type StartFromFolder } from "@/folders-view/dialogs/start-from-folder";
import { NEW_THREAD_TITLE } from "@/folders-view/dialogs/words";
import { readTreeState } from "@/folders-view/model/tree-wire";
import { useThreadFoldersSupported } from "@/sidebar-folders/actions";
import { useSidebarFolderStore } from "@/sidebar-folders/store";
import { useSessionStore } from "@/stores/session-store";
import { useSidebarStructure } from "../state/use-sidebar-structure";
import { folderStartFolder, sheetPickedPlace } from "./folder-start";

export interface FolderStart {
  /** The tree folder the thread is filed in, after any forward. */
  folderId: string;
  start: StartFromFolder;
  /** A folder's name, for the lines that say where a place came from. */
  folderName: (folderId: string) => string;
}

/**
 * The start sheet's folder mode: where a thread opened from a tree folder starts, and why. Null
 * when folder mode does not hold, and the sheet behaves as before.
 */
export function useFolderStart(input: {
  folderId: string | undefined;
  serverId: string;
  picked: SidebarFolderPlace | null;
}): FolderStart | null {
  const { folderId, serverId, picked } = input;
  const structure = useSidebarStructure();
  const supported = useThreadFoldersSupported();
  const records = useSidebarFolderStore(
    useShallow((state) => ({
      treeFolders: state.treeFolders,
      folderForward: state.folderForward,
      folderPlaces: state.folderPlaces,
      startingPlaces: state.startingPlaces,
    })),
  );
  const tree = useMemo(() => readTreeState(records), [records]);
  const workspaces = useSessionStore((state) => state.sessions[serverId]?.workspaces);
  // The daemon's own list of Spaces says which directories exist on it now.
  const directoryAvailable = useCallback(
    (placeServerId: string, path: string) => {
      if (placeServerId !== serverId || !workspaces) return false;
      for (const workspace of workspaces.values()) {
        if (workspace.workspaceDirectory === path || workspace.projectRootPath === path)
          return true;
      }
      return false;
    },
    [serverId, workspaces],
  );
  const resolvedFolderId = folderStartFolder({
    structure,
    folderId,
    tree,
    threadFoldersSupported: supported,
  });
  return useMemo(() => {
    if (resolvedFolderId === null) return null;
    return {
      folderId: resolvedFolderId,
      start: startFromFolder({
        folderId: resolvedFolderId,
        serverId,
        picked,
        supported,
        tree,
        directoryAvailable,
      }),
      folderName: (id) => tree.treeFolders[id]?.name ?? id,
    };
  }, [directoryAvailable, picked, resolvedFolderId, serverId, supported, tree]);
}

/**
 * The start sheet's folder mode, with what the sheet shows for it: the place starts as the
 * folder's unless the owner picks a project here, and the title reads "New thread".
 */
export function useStartSheetFolderMode(input: {
  folderId: string | undefined;
  serverId: string;
  selectedSourceDirectory: string | null;
  defaultTitle: string;
}): { folderStart: FolderStart | null; title: string; notePickedProject: () => void } {
  const { serverId, selectedSourceDirectory } = input;
  // The daemon the owner's pick was made on; switching the sheet to another daemon drops it.
  const [pickedOn, setPickedOn] = useState<string | null>(null);
  useEffect(() => {
    setPickedOn((current) => (current === null || current === serverId ? current : null));
  }, [serverId]);
  const picked = useMemo(
    () => sheetPickedPlace({ pickedOn, serverId, selectedSourceDirectory }),
    [pickedOn, selectedSourceDirectory, serverId],
  );
  const folderStart = useFolderStart({ folderId: input.folderId, serverId, picked });
  const notePickedProject = useCallback(() => setPickedOn(serverId), [serverId]);
  return {
    folderStart,
    title: folderStart ? NEW_THREAD_TITLE : input.defaultTitle,
    notePickedProject,
  };
}
