import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  focusedFolderId,
  focusedFolderRows,
  folderFocusWorld,
  sidebarProjectFolders,
  type SidebarSpaceKey,
} from "@/folders-view/model/focus-world";
import type {
  FolderTree,
  FolderTreeFolderNode,
  FolderViewRow,
  FolderViewThread,
} from "@/folders-view/model/rows";
import { useSidebarFocusController, type SidebarFocusController } from "@/sidebar-focus/context";
import {
  SIDEBAR_FOCUS_CONTENT_LEVEL,
  sidebarFocusTrail,
  type SidebarFocusCrumb,
} from "@/sidebar-focus/model";
import { FOCUS_TOP_LEVEL } from "./words";

export interface FolderFocus<T extends FolderViewThread> {
  controller: SidebarFocusController;
  /** The focused folder, whose own row the breadcrumb replaces; null with nothing focused. */
  folder: FolderTreeFolderNode<T> | null;
  /** The rows to draw: the focused folder's subtree, or every row. */
  rows: FolderViewRow<T>[];
  /** The breadcrumb's crumbs, or null with nothing focused. */
  trail: SidebarFocusCrumb[] | null;
  /** Levels the drawn rows sit under the list's edge: one under the breadcrumb while focused. */
  levelOffset: number;
}

/**
 * Focus for the folder sidebar: the existing Focus store and rules, over the folder sidebar's own
 * folders. The store keeps its one target, so focus is shared with today's list by its rules.
 */
export function useFolderFocus<T extends FolderViewThread>(input: {
  tree: FolderTree<T>;
  /** The sidebar's Project keys, as today's rows and the compact rail focus them. */
  projectNames: ReadonlyMap<string, string>;
  /** The sidebar's Spaces, which tie a Project key to its Project's folder. */
  workspaceEntries: ReadonlyMap<string, SidebarSpaceKey>;
  rows: FolderViewRow<T>[];
}): FolderFocus<T> {
  const { tree, projectNames, workspaceEntries, rows } = input;
  const { t } = useTranslation();
  const projectFolders = useMemo(
    () =>
      sidebarProjectFolders(tree, {
        projectKeys: projectNames.keys(),
        spaces: workspaceEntries.values(),
      }),
    [tree, projectNames, workspaceEntries],
  );
  const world = useMemo(() => folderFocusWorld(tree, projectFolders), [tree, projectFolders]);
  const controller = useSidebarFocusController({ world, enabled: true });
  const { focus } = controller;
  const folderId = focusedFolderId(focus, projectFolders);
  const shown = useMemo(() => focusedFolderRows(tree, folderId) ?? rows, [tree, folderId, rows]);
  const trail = useMemo(
    () =>
      focus
        ? sidebarFocusTrail({
            target: focus,
            world,
            labels: {
              allProjects: FOCUS_TOP_LEVEL,
              standing: "Standing",
              factory: t("projectFactory.folder"),
              pinned: t("sidebar.pinned.title"),
            },
          })
        : null,
    [focus, world, t],
  );
  const folder = folderId === null ? null : (tree.folders.get(folderId) ?? null);
  return {
    controller,
    folder,
    rows: shown,
    trail,
    levelOffset: folder === null ? 0 : SIDEBAR_FOCUS_CONTENT_LEVEL,
  };
}
