import { useCallback, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { usePinnedSidebarThreads } from "@/hooks/use-sidebar-thread-pins";
import { useSidebarFocusStore } from "@/sidebar-focus/store";
import { useSidebarFolderStore } from "@/sidebar-folders/store";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { hoverStyle, rowSurface } from "@/styles/hover";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { useVortonTouch } from "@/vorton-touch";
import { sidebarContainerRowStyles } from "./container-row";
import { GlobalCard } from "./global-card-shell";
import { sidebarIndentStyle } from "./indent";
import { SidebarFolderIcon, SidebarLeadingSlot, SidebarPinIcon } from "./leading-slot";
import { useOptionalSidebarModel } from "./sidebar-model";
import { SidebarInsetContext } from "./sidebar-separator";
import { useSidebarRowDensity } from "./use-sidebar-row-density";
import { PinnedThreadLines } from "./workspace-thread-rows";

const HEADING_ICON = <TaskCardIcon kind="pin" size={14} calm />;
const FOLDER_ICON = <SidebarFolderIcon calm />;
const WORKSPACE_PIN_ICON = <SidebarPinIcon calm />;
const EMPTY_WORKSPACE_ENTRIES: ReadonlyMap<string, SidebarWorkspaceEntry> = new Map();
const SELECTED_STATE = { selected: true } as const;

interface PinnedFolderItem {
  id: string;
  name: string;
  createdAt: string;
}

function usePinnedSidebarFolders(): PinnedFolderItem[] {
  const { treeFolders, treePinned, treeArchived } = useSidebarFolderStore(
    useShallow((state) => ({
      treeFolders: state.treeFolders,
      treePinned: state.treePinned,
      treeArchived: state.treeArchived,
    })),
  );
  return useMemo(() => {
    if (!treeFolders || !treePinned) return [];
    const items: PinnedFolderItem[] = [];
    for (const folder of Object.values(treeFolders)) {
      if (treePinned[folder.id] !== true) continue;
      if (treeArchived?.[folder.id]) continue;
      items.push({ id: folder.id, name: folder.name, createdAt: folder.createdAt });
    }
    items.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return items;
  }, [treeArchived, treeFolders, treePinned]);
}

function PinnedFolderRow({ folder }: { folder: PinnedFolderItem }) {
  const density = useSidebarRowDensity();
  const touch = useVortonTouch();
  const selected = useSidebarFocusStore(
    (state) => state.focus?.target.kind === "folder" && state.focus.target.folderId === folder.id,
  );
  const handlePress = useCallback(() => {
    useSidebarFocusStore.getState().setFocus({
      target: { kind: "folder", folderId: folder.id },
      ancestors: [],
    });
  }, [folder.id]);
  const rowStyle = useMemo(
    () => [
      sidebarContainerRowStyles.row,
      density,
      sidebarIndentStyle(0),
      selected ? styles.rowSelected : !touch && styles.rowHoverable,
    ],
    [density, selected, touch],
  );
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={folder.name}
      accessibilityState={selected ? SELECTED_STATE : undefined}
      onPress={handlePress}
      style={rowStyle}
      highlightStyle={sidebarContainerRowStyles.rowPressed}
      testID={`global-pinned-folder-${folder.id}`}
    >
      <SidebarLeadingSlot chevron={null}>{FOLDER_ICON}</SidebarLeadingSlot>
      <Text
        style={[
          sidebarContainerRowStyles.title,
          selected ? styles.rowSelectedTitle : styles.rowTitle,
        ]}
        numberOfLines={1}
      >
        {folder.name}
      </Text>
    </PressHighlight>
  );
}

function PinnedWorkspaceRow({
  entry,
  onBeforeNavigate,
}: {
  entry: SidebarWorkspaceEntry;
  onBeforeNavigate?: () => void;
}) {
  const density = useSidebarRowDensity();
  const touch = useVortonTouch();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    navigateToWorkspace({ serverId: entry.serverId, workspaceId: entry.workspaceId });
  }, [entry.serverId, entry.workspaceId, onBeforeNavigate]);
  const rowStyle = useMemo(
    () => [
      sidebarContainerRowStyles.row,
      density,
      sidebarIndentStyle(0),
      !touch && styles.rowHoverable,
    ],
    [density, touch],
  );
  const label = entry.title?.trim() || entry.workspaceDirectoryLabel || entry.projectName;
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={handlePress}
      style={rowStyle}
      highlightStyle={sidebarContainerRowStyles.rowPressed}
      testID={`global-pinned-workspace-${entry.workspaceKey}`}
    >
      <SidebarLeadingSlot chevron={null}>{WORKSPACE_PIN_ICON}</SidebarLeadingSlot>
      <Text style={[sidebarContainerRowStyles.title, styles.rowTitle]} numberOfLines={1}>
        {label}
      </Text>
    </PressHighlight>
  );
}

/**
 * Expandable and collapsible Pinned section rendered in the top global block of the sidebar,
 * directly alongside Live previews and Open questions.
 */
export function GlobalPinnedCard({ onBeforeNavigate }: { onBeforeNavigate?: () => void }) {
  const { t } = useTranslation();
  const sidebarModel = useOptionalSidebarModel();
  const sidebarInset = useContext(SidebarInsetContext);
  const workspaceEntriesByKey = sidebarModel?.workspaceEntriesByKey ?? EMPTY_WORKSPACE_ENTRIES;
  const pinnedThreads = usePinnedSidebarThreads(workspaceEntriesByKey);
  const pinnedFolders = usePinnedSidebarFolders();
  const pinnedWorkspaces = useMemo(() => {
    const pinnedChats = sidebarModel?.pinnedGroups.pinnedChats ?? [];
    if (pinnedChats.length === 0) return [];
    const pinnedThreadWorkspaceKeys = new Set(pinnedThreads.map((thread) => thread.workspaceKey));
    const entries: SidebarWorkspaceEntry[] = [];
    for (const chat of pinnedChats) {
      const entry = workspaceEntriesByKey.get(chat.workspaceKey);
      if (!entry || pinnedThreadWorkspaceKeys.has(entry.workspaceKey)) continue;
      entries.push(entry);
    }
    return entries;
  }, [pinnedThreads, sidebarModel?.pinnedGroups.pinnedChats, workspaceEntriesByKey]);

  const listStyle = useMemo(
    () => [styles.list, inlineUnistylesStyle({ paddingHorizontal: sidebarInset })],
    [sidebarInset],
  );

  const count = pinnedFolders.length + pinnedWorkspaces.length + pinnedThreads.length;
  if (count === 0) return null;

  const title = t("sidebar.pinned.title");
  return (
    <GlobalCard
      kind="globalPinned"
      title={title}
      icon={HEADING_ICON}
      count={count}
      countLabel={`${count} pinned ${count === 1 ? "item" : "items"}`}
      testID="global-pinned-card"
    >
      <View style={listStyle} testID="global-pinned-list">
        {pinnedFolders.map((folder) => (
          <PinnedFolderRow key={folder.id} folder={folder} />
        ))}
        {pinnedWorkspaces.map((entry) => (
          <PinnedWorkspaceRow
            key={entry.workspaceKey}
            entry={entry}
            onBeforeNavigate={onBeforeNavigate}
          />
        ))}
        <PinnedThreadLines
          threads={pinnedThreads}
          pinnedFocused
          onBeforeNavigate={onBeforeNavigate}
        />
      </View>
    </GlobalCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: {
    paddingVertical: theme.spacing[0.5],
  },
  rowHoverable: hoverStyle({ backgroundColor: theme.colors.surfaceSidebarHover }),
  rowSelected: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
    ...rowSurface(theme.colors.surfaceSidebarSelected),
  },
  rowTitle: {
    color: theme.colors.foregroundMuted,
  },
  rowSelectedTitle: {
    color: theme.colors.foreground,
  },
}));
