import { useMemo, useState, type ReactNode } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { resolveAgentLabel } from "@/agent-presentation";
import { ThreadOutlineRow, useOpenThread } from "@/components/sidebar/thread-outline";
import { sidebarTrailingActionStyles } from "@/components/sidebar/trailing-actions";
import { WorkspaceThreadLine } from "@/components/sidebar/workspace-thread-rows";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { useLayoutSetting } from "@/layout-settings/use-layout-setting";
import { useSessionStore } from "@/stores/session-store";
import { hoverGroup, hoverSurface, revealOnGroupHover, rowSurface } from "@/styles/hover";
import type { WorkspaceThreadRow } from "@/utils/workspace-agent-activity";
import { useVortonTouch } from "@/vorton-touch";
import { useFolderThreadContextPages } from "./folder-thread-menu";
import { ThreadChecklistMark } from "./thread-checklist-mark";

/** Row hover group: the thread's ⋮ actions menu reveals while the row is hovered or focused. */
const FOLDER_THREAD_ROW_HOVER_GROUP = "folder-thread-row";

export interface FolderThreadMenuState {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface FolderThreadLineProps {
  serverId: string;
  row: WorkspaceThreadRow;
  indentLevel: number;
  placeKey: string | null;
  placeName: string;
  onBeforeNavigate?: () => void;
  /** False where no folder or directory is above the line, which then has no tree line. */
  nested?: boolean;
  /** The line's hover-revealed ⋮ actions menu, given the title and lifted open state. */
  renderMenu?: (title: string, state: FolderThreadMenuState) => ReactNode;
  /** Optional shared right-click context menu matching the hover ⋮ menu. */
  renderContextMenu?: (title: string) => {
    content: ReactNode;
    workspace?: SidebarWorkspaceEntry;
    width?: number;
  };
}

/**
 * A thread in the folder sidebar: the existing sidebar's thread line, with its checklist progress
 * and hover-revealed ⋮ menu beside it. They sit outside the line's button, so pressing a control
 * never opens the thread. With thread rows as marks it is drawn as an outline row, as under a workspace.
 */
export function FolderThreadLine({
  serverId,
  row,
  indentLevel,
  placeName,
  nested = true,
  onBeforeNavigate,
  renderMenu,
  renderContextMenu,
}: FolderThreadLineProps) {
  const { t } = useTranslation();
  const touch = useVortonTouch();
  const compact = useIsCompactFormFactor();
  const [menuOpen, setMenuOpen] = useState(false);
  const title = resolveAgentLabel(row.title) ?? t("sidebar.threads.untitled");
  const outlined = useLayoutSetting("sidebarRows") === "mark";
  const workspaceId =
    useSessionStore((state) => state.sessions[serverId]?.agents.get(row.agentId)?.workspaceId) ??
    "";
  const openThread = useOpenThread({ serverId, workspaceId });
  const selected = openThread.agentId === row.agentId;
  const alwaysShowMenu = menuOpen || touch || compact || isNative;
  const menuNode = useMemo(
    () => (renderMenu ? renderMenu(title, { open: menuOpen, onOpenChange: setMenuOpen }) : null),
    [menuOpen, renderMenu, title],
  );
  const rawContextMenu = useMemo(
    () => (renderContextMenu ? renderContextMenu(title) : undefined),
    [renderContextMenu, title],
  );
  const contextPages = useFolderThreadContextPages(rawContextMenu?.workspace);
  const contextMenu = useMemo(
    () => (rawContextMenu ? { ...rawContextMenu, pages: contextPages } : undefined),
    [contextPages, rawContextMenu],
  );
  const controls = useMemo(
    () => (
      <View
        style={[sidebarTrailingActionStyles.rail, touch && sidebarTrailingActionStyles.railTouch]}
      >
        <ThreadChecklistMark serverId={serverId} agentId={row.agentId} />
        {menuNode ? (
          <View
            testID={`folder-thread-menu-reveal-${row.agentId}`}
            style={alwaysShowMenu ? undefined : styles.kebabReveal}
          >
            {menuNode}
          </View>
        ) : null}
      </View>
    ),
    [alwaysShowMenu, menuNode, row.agentId, serverId, touch],
  );
  const rowStyle = useMemo(
    () => [
      styles.row,
      styles.rowGroup,
      !selected && styles.rowHoverable,
      selected && styles.rowSelected,
    ],
    [selected],
  );
  const line = {
    serverId,
    row,
    indentLevel,
    onBeforeNavigate,
    projectName: placeName || undefined,
    contextMenu,
  };
  if (outlined) {
    return (
      <View style={styles.rowGroup}>
        <ThreadOutlineRow
          serverId={serverId}
          workspaceId={workspaceId}
          agentId={row.agentId}
          indentLevel={indentLevel}
          open={openThread}
          rail={nested}
          trailing={controls}
          onBeforeNavigate={onBeforeNavigate}
        >
          {({ lit }) => <WorkspaceThreadLine {...line} lit={lit} />}
        </ThreadOutlineRow>
      </View>
    );
  }
  return (
    <View testID={`folder-thread-row-${row.agentId}`} style={rowStyle}>
      <View style={styles.line}>
        <WorkspaceThreadLine {...line} selected={selected} rowOwnsSurface />
      </View>
      {controls}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    marginBottom: theme.spacing[0.5],
    paddingRight: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    userSelect: "none",
  },
  rowGroup: hoverGroup(FOLDER_THREAD_ROW_HOVER_GROUP),
  rowHoverable: hoverSurface(theme.colors.surfaceSidebar, theme.colors.surfaceSidebarHover),
  rowSelected: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
    ...rowSurface(theme.colors.surfaceSidebarSelected),
  },
  kebabReveal: revealOnGroupHover(FOLDER_THREAD_ROW_HOVER_GROUP),
  line: { flex: 1, minWidth: 0 },
}));
