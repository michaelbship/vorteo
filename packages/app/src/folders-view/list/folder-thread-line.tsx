import { useMemo, useState, type ReactNode } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { resolveAgentLabel } from "@/agent-presentation";
import { ThreadOutlineRow, useOpenThread } from "@/components/sidebar/thread-outline";
import { sidebarTrailingActionStyles } from "@/components/sidebar/trailing-actions";
import { WorkspaceThreadLine } from "@/components/sidebar/workspace-thread-rows";
import { TrailingActionScrim } from "@/components/ui/trailing-action-scrim";
import {
  WorkspaceHoverCard,
  type WorkspaceHoverThreadInfo,
} from "@/components/workspace-hover-card";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { useThreadPinState } from "@/hooks/use-sidebar-thread-pins";
import { useLayoutSetting } from "@/layout-settings/use-layout-setting";
import { useSessionStore } from "@/stores/session-store";
import {
  followRowSurface,
  hoverGroup,
  hoverSurface,
  revealOnGroupHover,
  rowSurface,
} from "@/styles/hover";
import type { SidebarSurfaceBackdrop } from "@/styles/surface-backdrop";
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
  /** The workspace backing this thread, so hovering opens the rich WorkspaceHoverCard. */
  workspace?: SidebarWorkspaceEntry;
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
 * flush on the right edge and the ⋮ menu overlaid with a gradient scrim on hover (taking zero
 * layout space at rest). Hovering the row opens the full WorkspaceHoverCard merged with the
 * thread's own title and state.
 */
export function FolderThreadLine({
  serverId,
  row,
  indentLevel,
  placeName,
  workspace,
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
  const { isPinned } = useThreadPinState(serverId, row.agentId);
  const inlineMenu = touch || compact || isNative;
  let scrimBackdrop: SidebarSurfaceBackdrop = "surfaceSidebarHover";
  if (selected) {
    scrimBackdrop = "surfaceSidebarSelected";
  } else if (menuOpen) {
    scrimBackdrop = "surfaceSidebar";
  }
  const menuNode = useMemo(
    () => (renderMenu ? renderMenu(title, { open: menuOpen, onOpenChange: setMenuOpen }) : null),
    [menuOpen, renderMenu, title],
  );
  const rawContextMenu = useMemo(
    () => (renderContextMenu ? renderContextMenu(title) : undefined),
    [renderContextMenu, title],
  );
  const contextPages = useFolderThreadContextPages(rawContextMenu?.workspace ?? workspace);
  const contextMenu = useMemo(
    () => (rawContextMenu ? { ...rawContextMenu, pages: contextPages } : undefined),
    [contextPages, rawContextMenu],
  );
  const inlineControls = useMemo(
    () => (
      <View
        style={[
          styles.trailingMarks,
          inlineMenu && sidebarTrailingActionStyles.rail,
          touch && sidebarTrailingActionStyles.railTouch,
        ]}
      >
        <ThreadChecklistMark serverId={serverId} agentId={row.agentId} />
        {inlineMenu ? menuNode : null}
      </View>
    ),
    [inlineMenu, menuNode, row.agentId, serverId, touch],
  );
  const overlayMenu = useMemo(
    () =>
      !inlineMenu && menuNode ? (
        <View
          testID={`folder-thread-menu-reveal-${row.agentId}`}
          style={[styles.menuOverlay, !menuOpen && styles.kebabReveal]}
        >
          <TrailingActionScrim backdrop={scrimBackdrop} variant="fade" testID="sidebar-menu-fade" />
          <View style={[styles.menuOverlayAction, styles.menuOverlaySolid(scrimBackdrop)]}>
            {menuNode}
          </View>
        </View>
      ) : null,
    [inlineMenu, menuNode, menuOpen, row.agentId, scrimBackdrop],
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
  const threadHoverInfo = useMemo<WorkspaceHoverThreadInfo>(
    () => ({
      agentId: row.agentId,
      title,
      state: row.state,
      openQuestions: row.openQuestions,
      quotaResetsAt: row.quotaResetsAt,
      quotaProvider: row.quotaProvider,
      migratedFromDev: row.migratedFromDev,
      isPinned,
    }),
    [
      isPinned,
      row.agentId,
      row.migratedFromDev,
      row.openQuestions,
      row.quotaProvider,
      row.quotaResetsAt,
      row.state,
      title,
    ],
  );
  const line = {
    serverId,
    row,
    indentLevel,
    onBeforeNavigate,
    projectName: placeName || undefined,
    contextMenu,
  };
  const content = outlined ? (
    <View style={[styles.rowGroup, styles.outlinedWrapper]}>
      <ThreadOutlineRow
        serverId={serverId}
        workspaceId={workspaceId}
        agentId={row.agentId}
        indentLevel={indentLevel}
        open={openThread}
        rail={nested}
        trailing={inlineControls}
        onBeforeNavigate={onBeforeNavigate}
      >
        {({ lit }) => <WorkspaceThreadLine {...line} lit={lit} />}
      </ThreadOutlineRow>
      {overlayMenu}
    </View>
  ) : (
    <View testID={`folder-thread-row-${row.agentId}`} style={rowStyle}>
      <View style={styles.line}>
        <WorkspaceThreadLine {...line} selected={selected} rowOwnsSurface />
      </View>
      {inlineControls}
      {overlayMenu}
    </View>
  );
  if (!workspace) return content;
  return (
    <WorkspaceHoverCard
      workspace={workspace}
      prHint={workspace.prHint}
      isDragging={false}
      disabled={menuOpen}
      thread={threadHoverInfo}
    >
      {content}
    </WorkspaceHoverCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    marginBottom: theme.spacing[0.5],
    paddingRight: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
    userSelect: "none",
  },
  outlinedWrapper: { position: "relative" },
  rowGroup: hoverGroup(FOLDER_THREAD_ROW_HOVER_GROUP),
  rowHoverable: hoverSurface(theme.colors.surfaceSidebar, theme.colors.surfaceSidebarHover),
  rowSelected: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
    ...rowSurface(theme.colors.surfaceSidebarSelected),
  },
  trailingMarks: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexShrink: 0,
  },
  // Overlaid at the right edge with a smooth gradient scrim: takes zero layout space at rest.
  menuOverlay: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "stretch",
    zIndex: 1,
  },
  menuOverlayAction: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingRight: theme.spacing[1],
  },
  menuOverlaySolid: (backdrop: SidebarSurfaceBackdrop) => followRowSurface(theme.colors[backdrop]),
  kebabReveal: revealOnGroupHover(FOLDER_THREAD_ROW_HOVER_GROUP),
  line: { flex: 1, minWidth: 0 },
}));
