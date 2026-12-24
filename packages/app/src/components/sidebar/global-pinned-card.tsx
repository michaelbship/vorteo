import { memo, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { shallow, useShallow } from "zustand/shallow";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { usePinnedSidebarThreads, type PinnedSidebarThread } from "@/hooks/use-sidebar-thread-pins";
import { useSidebarFolderStore } from "@/sidebar-folders/store";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { GlobalCard } from "./global-card-shell";
import { PinnedGroups, type PinnedFolderItem } from "./pinned-rows";
import { useOptionalSidebarModel } from "./sidebar-model";
import { SidebarInsetContext, SidebarSectionRule } from "./sidebar-separator";

const HEADING_ICON = <TaskCardIcon kind="pin" size={14} calm />;
const EMPTY_WORKSPACE_ENTRIES: ReadonlyMap<string, SidebarWorkspaceEntry> = new Map();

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

/**
 * Expandable and collapsible Pinned section: in the top global block of a floating sidebar,
 * alongside Live previews and Open questions, or above the folder list in a docked one, where a
 * rule parts it from the folders.
 */
export function GlobalPinnedCard({
  onBeforeNavigate,
  endRule,
}: {
  onBeforeNavigate?: () => void;
  /** Draws a rule under the card, as long as it has a pin to show. */
  endRule?: boolean;
}) {
  const sidebarModel = useOptionalSidebarModel();
  const workspaceEntriesByKey = sidebarModel?.workspaceEntriesByKey ?? EMPTY_WORKSPACE_ENTRIES;
  const pinnedThreads = usePinnedSidebarThreads(workspaceEntriesByKey);
  const pinnedFolders = usePinnedSidebarFolders();
  const pinnedWorkspaces = useMemo(() => {
    const pinnedChats = sidebarModel?.pinnedGroups.pinnedChats ?? [];
    if (pinnedChats.length === 0) return [];
    const entries: SidebarWorkspaceEntry[] = [];
    for (const chat of pinnedChats) {
      const entry = workspaceEntriesByKey.get(chat.workspaceKey);
      if (entry) entries.push(entry);
    }
    return entries;
  }, [sidebarModel?.pinnedGroups.pinnedChats, workspaceEntriesByKey]);
  return (
    <PinnedCard
      threads={pinnedThreads}
      folders={pinnedFolders}
      workspaces={pinnedWorkspaces}
      onBeforeNavigate={onBeforeNavigate}
      endRule={endRule}
    />
  );
}

interface PinnedCardProps {
  threads: readonly PinnedSidebarThread[];
  folders: readonly PinnedFolderItem[];
  workspaces: readonly SidebarWorkspaceEntry[];
  onBeforeNavigate?: () => void;
  endRule?: boolean;
}

/** The sidebar's model changes with every thread; the card redraws only when a pin does. */
function samePins(left: PinnedCardProps, right: PinnedCardProps): boolean {
  return (
    left.threads === right.threads &&
    left.folders === right.folders &&
    shallow(left.workspaces, right.workspaces) &&
    left.onBeforeNavigate === right.onBeforeNavigate &&
    left.endRule === right.endRule
  );
}

const PinnedCard = memo(function PinnedCard({
  threads,
  folders,
  workspaces,
  onBeforeNavigate,
  endRule,
}: PinnedCardProps) {
  const { t } = useTranslation();
  const sidebarInset = useContext(SidebarInsetContext);
  const listStyle = useMemo(
    () => [styles.list, inlineUnistylesStyle({ paddingHorizontal: sidebarInset })],
    [sidebarInset],
  );

  const count = folders.length + workspaces.length + threads.length;
  if (count === 0) return null;

  const title = t("sidebar.pinned.title");
  return (
    <>
      <GlobalCard
        kind="globalPinned"
        title={title}
        icon={HEADING_ICON}
        count={count}
        countLabel={`${count} pinned ${count === 1 ? "item" : "items"}`}
        testID="global-pinned-card"
      >
        <View style={listStyle} testID="global-pinned-list">
          <PinnedGroups
            folders={folders}
            workspaces={workspaces}
            threads={threads}
            onBeforeNavigate={onBeforeNavigate}
          />
        </View>
      </GlobalCard>
      {endRule ? <SidebarSectionRule testID="global-pinned-end-rule" /> : null}
    </>
  );
}, samePins);

const styles = StyleSheet.create((theme) => ({
  list: {
    paddingVertical: theme.spacing[0.5],
  },
}));
