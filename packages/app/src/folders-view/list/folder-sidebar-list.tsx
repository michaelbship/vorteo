import { createElement, useCallback, useMemo, useState, type ReactNode } from "react";
import type { ListRenderItem } from "react-native";
import { FlatList } from "@/components/ui/scroll-view";
import type { FolderCollapseInput } from "@/folders-view/model/actions";
import { buildDemoFolderTree } from "@/folders-view/model/demo";
import {
  buildFolderTree,
  type FolderTreeFolderNode,
  type FolderViewRow,
} from "@/folders-view/model/rows";
import type { SetupProject, SetupSpace } from "@/folders-view/model/setup";
import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import type { FolderSidebarThread } from "../state/folder-view-threads";
import { useFolderSetup } from "../state/use-folder-setup";
import { useRevealOnOpen } from "../state/use-reveal-on-open";
import { presentFolderSidebar, useFolderSidebar } from "../state/use-folder-sidebar";
import { FolderRow } from "./folder-row";
import { useFolderSidebarControls } from "./folder-sidebar-controls";
import { FolderThreadLine } from "./folder-thread-line";

type SidebarRow = FolderViewRow<FolderSidebarThread>;

interface FolderSidebarRenderers {
  renderFolderMenu?: (node: FolderTreeFolderNode<FolderSidebarThread>) => ReactNode;
  renderNewButton?: (parentId: string | null) => ReactNode;
  renderThreadMenu?: (thread: FolderSidebarThread, title: string) => ReactNode;
  /** Drawn under the top New button: the tidy notice and the paused-edits line. */
  headerNotices?: ReactNode;
}

interface FolderSidebarListProps {
  workspaceEntries: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNames: ReadonlyMap<string, string>;
  listTopComponent?: ReactNode;
  onBeforeNavigate?: () => void;
}

interface FolderSidebarRowsProps extends FolderSidebarRenderers {
  presentation: ReturnType<typeof presentFolderSidebar>;
  projectNames: ReadonlyMap<string, string>;
  listTopComponent?: ReactNode;
  onBeforeNavigate?: () => void;
  setFolderCollapsed: (input: FolderCollapseInput) => void;
}

function rowKey(row: SidebarRow): string {
  return row.key;
}

function FolderSidebarRows({
  presentation: { rows, marks, rollups },
  projectNames,
  listTopComponent,
  renderFolderMenu,
  renderNewButton,
  renderThreadMenu,
  headerNotices,
  onBeforeNavigate,
  setFolderCollapsed,
}: FolderSidebarRowsProps) {
  const renderItem = useCallback<ListRenderItem<SidebarRow>>(
    ({ item }) => {
      if (item.kind === "folder") {
        const { node, depth } = item;
        const { id } = node.folder;
        const placeKey = marks.folders.get(id) ?? null;
        const placeName = placeKey === null ? "" : (projectNames.get(placeKey) ?? "");
        return createElement(FolderRow, {
          node,
          depth,
          rollup: rollups.get(id),
          placeKey,
          placeName,
          onToggle: () => setFolderCollapsed({ folderId: id, collapsed: !node.collapsed }),
          newButton: renderNewButton?.(id) ?? null,
          menu: renderFolderMenu?.(node) ?? null,
        });
      }

      const { thread } = item.node;
      const placeKey = marks.threads.has(item.key) ? thread.directoryKey : null;
      const placeName = placeKey === null ? "" : (projectNames.get(placeKey) ?? "");
      return createElement(FolderThreadLine, {
        serverId: thread.serverId,
        row: thread.row,
        indentLevel: item.depth,
        placeKey,
        placeName,
        onBeforeNavigate,
        renderMenu: renderThreadMenu
          ? (title: string) => renderThreadMenu(thread, title)
          : undefined,
      });
    },
    [
      marks,
      onBeforeNavigate,
      projectNames,
      renderFolderMenu,
      renderNewButton,
      renderThreadMenu,
      rollups,
      setFolderCollapsed,
    ],
  );
  const newButton = renderNewButton?.(null) ?? null;
  const header =
    listTopComponent == null && newButton === null && headerNotices == null ? null : (
      <>
        {listTopComponent}
        {newButton}
        {headerNotices}
      </>
    );
  return (
    <FlatList
      data={rows}
      renderItem={renderItem}
      keyExtractor={rowKey}
      ListHeaderComponent={header}
    />
  );
}

export function FolderSidebarList({
  workspaceEntries,
  projectNames,
  listTopComponent,
  onBeforeNavigate,
}: FolderSidebarListProps) {
  const setupInFlight = useFolderSetup({ structure: "folders" });
  const sidebar = useFolderSidebar({ workspaceEntries });
  useRevealOnOpen({ tree: sidebar.tree, treeState: sidebar.treeState, setupInFlight });
  const controls = useFolderSidebarControls({
    treeState: sidebar.treeState,
    tree: sidebar.tree,
    actions: sidebar.actions,
    workspaceEntries,
    setupInFlight,
    onBeforeNavigate,
  });
  return (
    <>
      <FolderSidebarRows
        presentation={sidebar}
        projectNames={projectNames}
        listTopComponent={listTopComponent}
        onBeforeNavigate={onBeforeNavigate}
        renderFolderMenu={controls.renderFolderMenu}
        renderNewButton={controls.renderNewButton}
        renderThreadMenu={controls.renderThreadMenu}
        headerNotices={controls.notices}
        setFolderCollapsed={sidebar.actions.setFolderCollapsed}
      />
      {controls.dialogs}
    </>
  );
}

interface FolderSidebarDemoProps extends FolderSidebarRenderers {
  serverId: string;
  projects: SetupProject[];
  spaces: SetupSpace[];
  threads: FolderSidebarThread[];
}

export function FolderSidebarListForDemo({
  serverId,
  projects,
  spaces,
  threads,
  ...renderers
}: FolderSidebarDemoProps) {
  const [treeCollapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const setFolderCollapsed = useCallback(({ folderId, collapsed }: FolderCollapseInput) => {
    setCollapsed((current) => ({ ...current, [folderId]: collapsed }));
  }, []);
  const treeState = useMemo(
    () => buildDemoFolderTree({ serverId, at: "2026-01-01T00:00:00.000Z", projects, spaces }),
    [projects, serverId, spaces],
  );
  const projectNames = useMemo(
    () => new Map(projects.map(({ key, name }) => [key, name])),
    [projects],
  );
  const presentation = useMemo(() => {
    const tree = buildFolderTree({ tree: { ...treeState, treeCollapsed }, threads });
    return presentFolderSidebar(tree, (folderId) => {
      const place = treeState.folderPlaces[folderId];
      if (!place || place.serverId !== serverId) return null;
      const space = spaces.find(({ directory }) => directory === place.path);
      if (space) return space.projectKey;
      return projects.find(({ directory }) => directory === place.path)?.key ?? null;
    });
  }, [projects, serverId, spaces, threads, treeCollapsed, treeState]);

  return (
    <FolderSidebarRows
      {...renderers}
      presentation={presentation}
      projectNames={projectNames}
      setFolderCollapsed={setFolderCollapsed}
    />
  );
}
