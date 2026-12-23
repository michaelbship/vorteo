import { useEffect } from "react";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import AsyncStorage from "@/storage/app-storage";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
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
 * Closes the open folder dialog unless the folder sidebar is shown. A request left open while
 * today's sidebar or the Demo is drawn would otherwise pop back the moment folders return.
 */
export function closeFolderRequestsUnless(active: boolean): void {
  if (!active && useFolderSidebarRequest.getState().request !== null) {
    useFolderSidebarRequest.getState().close();
  }
}

/** Called by whatever decides whether the folder sidebar is shown, on every change of that. */
export function useCloseFolderRequestsUnless(active: boolean): void {
  useEffect(() => {
    closeFolderRequestsUnless(active);
  }, [active]);
}

/**
 * A dismissed tidy notice stays hidden, across reloads. Settings' "Tidy folders" row is the way
 * back to tidy, so the dismissal is kept on the device.
 */
export const PERSIST_TIDY_DISMISSAL = true;

const TidyDismissalSchema = z.object({ dismissed: z.boolean() });

export const useTidyNoticeDismissal = create<{ dismissed: boolean; dismiss: () => void }>()(
  persist(
    (set) => ({
      dismissed: false,
      dismiss: () => set({ dismissed: true }),
    }),
    {
      name: "folder-tidy-notice-dismissal",
      storage: createValidatedPersistStorage(AsyncStorage, TidyDismissalSchema),
      partialize: (state) => ({ dismissed: state.dismissed }),
      version: 1,
    },
  ),
);

export interface FolderTidyNoticeSnapshot {
  count: number;
  waitsFor: readonly string[] | null;
}

function sameStringList(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

/**
 * Live tidy maintenance notice state published by the active folder sidebar and rendered in the
 * bottom sidebar system-maintenance footer beside model release notices.
 */
export const useFolderTidyNoticeState = create<
  FolderTidyNoticeSnapshot & {
    publish: (next: FolderTidyNoticeSnapshot) => void;
    clear: () => void;
  }
>((set) => ({
  count: 0,
  waitsFor: null,
  publish: (next) =>
    set((current) =>
      current.count === next.count && sameStringList(current.waitsFor, next.waitsFor)
        ? current
        : next,
    ),
  clear: () =>
    set((current) =>
      current.count === 0 && current.waitsFor === null ? current : { count: 0, waitsFor: null },
    ),
}));

export interface FolderCollapseAllSnapshot {
  /** Every folder currently in the tree that has children. */
  collapsibleFolderIds: readonly string[];
  /** True when at least one collapsible folder is currently expanded. */
  anyExpanded: boolean;
  /** Atomically collapses or expands every collapsible folder (plus nested subagent/thread folds). */
  setAllCollapsed: ((collapsed: boolean) => void) | null;
}

const EMPTY_COLLAPSE_ALL: FolderCollapseAllSnapshot = {
  collapsibleFolderIds: [],
  anyExpanded: false,
  setAllCollapsed: null,
};

/** Live expand-all / collapse-all state published by the active folder sidebar for the top ⋮ menu. */
export const useFolderCollapseAllState = create<
  FolderCollapseAllSnapshot & {
    publish: (next: FolderCollapseAllSnapshot) => void;
    clear: () => void;
  }
>((set) => ({
  ...EMPTY_COLLAPSE_ALL,
  publish: (next) =>
    set((current) =>
      current.anyExpanded === next.anyExpanded &&
      current.setAllCollapsed === next.setAllCollapsed &&
      sameStringList(current.collapsibleFolderIds, next.collapsibleFolderIds)
        ? current
        : next,
    ),
  clear: () =>
    set((current) =>
      current.collapsibleFolderIds.length === 0 &&
      !current.anyExpanded &&
      current.setAllCollapsed === null
        ? current
        : EMPTY_COLLAPSE_ALL,
    ),
}));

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
} as const satisfies Record<
  Exclude<FolderMenuRequest["kind"], "new-folder">,
  Exclude<FolderSidebarRequest["kind"], "new-folder" | "move-thread" | "tidy">
>;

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
      if (kind === "new-folder") ports.open({ kind: "new-folder", parentId: folderId });
      else ports.open({ kind: MENU_REQUESTS[kind], folderId });
    },
    onMoveThread(thread, title) {
      ports.open({ kind: "move-thread", thread, title });
    },
    onTidy() {
      ports.open({ kind: "tidy" });
    },
  };
}
