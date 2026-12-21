import { create } from "zustand";
import type { FolderMenuRequest } from "@/folders-view/dialogs/folder-menu";
import type { NewRequest } from "@/folders-view/dialogs/new-button";
import type { ThreadRef } from "@/folders-view/model/tree-wire";

export type FolderSidebarRequest =
  | { kind: "new-folder"; parentId: string | null }
  | { kind: "rename"; folderId: string }
  | { kind: "move-folder"; folderId: string }
  | { kind: "move-thread"; thread: ThreadRef; title: string }
  | { kind: "set-place"; folderId: string }
  | { kind: "tidy" };

/** The one dialog the folder sidebar has open. Not persisted: a reload closes it. */
export const useFolderSidebarRequest = create<{
  request: FolderSidebarRequest | null;
  open: (request: FolderSidebarRequest) => void;
  close: () => void;
}>((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

/**
 * A dismissed tidy notice stays hidden until the app reloads. It is not saved, because the
 * Settings row that would bring it back does not exist yet, so a lasting dismissal would leave
 * no way to tidy.
 */
export const PERSIST_TIDY_DISMISSAL = false;

export const useTidyNoticeDismissal = create<{ dismissed: boolean; dismiss: () => void }>(
  (set) => ({
    dismissed: false,
    dismiss: () => set({ dismissed: true }),
  }),
);

export interface FolderRequestHandlers {
  onNew: (request: NewRequest) => void;
  onMenuRequest: (request: FolderMenuRequest) => void;
  onMoveThread: (thread: ThreadRef, title: string) => void;
  onTidy: () => void;
}

const MENU_REQUESTS = {
  rename: "rename",
  move: "move-folder",
  "set-place": "set-place",
} as const satisfies Record<FolderMenuRequest["kind"], FolderSidebarRequest["kind"]>;

/** What each of the dialog parts' callbacks asks the sidebar to do. */
export function folderRequestHandlers(ports: {
  open: (request: FolderSidebarRequest) => void;
  startThread: (parentId: string | null) => void;
}): FolderRequestHandlers {
  return {
    onNew({ kind, parentId }) {
      if (kind === "folder") ports.open({ kind: "new-folder", parentId });
      else ports.startThread(parentId);
    },
    onMenuRequest({ kind, folderId }) {
      ports.open({ kind: MENU_REQUESTS[kind], folderId });
    },
    onMoveThread(thread, title) {
      ports.open({ kind: "move-thread", thread, title });
    },
    onTidy() {
      ports.open({ kind: "tidy" });
    },
  };
}
