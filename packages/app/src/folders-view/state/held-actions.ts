import type { FolderSidebarActions } from "@/folders-view/model/actions";

function refuseEdit(): false {
  return false;
}

function refuseFolderOrMove(): null {
  return null;
}

export function heldActions(): FolderSidebarActions {
  return {
    newFolder: refuseFolderOrMove,
    renameFolder: refuseEdit,
    removeFolder: refuseEdit,
    moveFolder: refuseEdit,
    moveThread: refuseFolderOrMove,
    setFolderPinned: refuseEdit,
    setFolderCollapsed: refuseEdit,
    setFolderPlace: refuseEdit,
  };
}

export function holdFolderSidebarActions(
  actions: FolderSidebarActions,
  isHeld: () => boolean,
): FolderSidebarActions {
  const held = heldActions();
  function current(): FolderSidebarActions {
    return isHeld() ? held : actions;
  }
  return {
    newFolder: (input) => current().newFolder(input),
    renameFolder: (folderId, name) => current().renameFolder(folderId, name),
    removeFolder: (folderId) => current().removeFolder(folderId),
    moveFolder: (input) => current().moveFolder(input),
    moveThread: (input) => current().moveThread(input),
    setFolderPinned: (input) => current().setFolderPinned(input),
    setFolderCollapsed: (input) => current().setFolderCollapsed(input),
    setFolderPlace: (folderId, place) => current().setFolderPlace(folderId, place),
  };
}
