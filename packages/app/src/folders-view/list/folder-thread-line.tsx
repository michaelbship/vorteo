import { Fragment, useMemo, type ReactNode } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { resolveAgentLabel } from "@/agent-presentation";
import { ThreadOutlineRow, useOpenThread } from "@/components/sidebar/thread-outline";
import { WorkspaceThreadLine } from "@/components/sidebar/workspace-thread-rows";
import { useLayoutSetting } from "@/layout-settings/use-layout-setting";
import { useSessionStore } from "@/stores/session-store";
import { hoverSurface, rowSurface } from "@/styles/hover";
import type { WorkspaceThreadRow } from "@/utils/workspace-agent-activity";
import { FolderPlaceIcon } from "./folder-row";
import { ThreadChecklistMark } from "./thread-checklist-mark";

interface FolderThreadLineProps {
  serverId: string;
  row: WorkspaceThreadRow;
  indentLevel: number;
  placeKey: string | null;
  placeName: string;
  onBeforeNavigate?: () => void;
  /** False where no folder or directory is above the line, which then has no tree line. */
  nested?: boolean;
  /** The line's trailing controls, given the title the line shows. */
  renderMenu?: (title: string) => ReactNode;
}

/**
 * A thread in the folder sidebar: the existing sidebar's thread line, with its checklist progress,
 * place and menu beside it. They sit outside the line's button, so pressing a control never opens the thread.
 * With thread rows as marks it is drawn as an outline row, as under a workspace.
 */
export function FolderThreadLine({
  serverId,
  row,
  indentLevel,
  placeKey,
  placeName,
  nested = true,
  onBeforeNavigate,
  renderMenu,
}: FolderThreadLineProps) {
  const { t } = useTranslation();
  const title = resolveAgentLabel(row.title) ?? t("sidebar.threads.untitled");
  const outlined = useLayoutSetting("sidebarRows") === "mark";
  const workspaceId =
    useSessionStore((state) => state.sessions[serverId]?.agents.get(row.agentId)?.workspaceId) ??
    "";
  const openThread = useOpenThread({ serverId, workspaceId });
  const selected = openThread.agentId === row.agentId;
  const controls = useMemo(
    () => (
      <Fragment>
        <ThreadChecklistMark serverId={serverId} agentId={row.agentId} />
        {placeKey === null ? null : (
          <FolderPlaceIcon placeKey={placeKey} placeName={placeName} size={12} />
        )}
        {renderMenu?.(title) ?? null}
      </Fragment>
    ),
    [placeKey, placeName, renderMenu, row.agentId, serverId, title],
  );
  const rowStyle = useMemo(
    () => [styles.row, !selected && styles.rowHoverable, selected && styles.rowSelected],
    [selected],
  );
  const line = { serverId, row, indentLevel, onBeforeNavigate };
  if (outlined) {
    return (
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
    paddingRight: theme.spacing[1],
    borderRadius: theme.borderRadius.lg,
    userSelect: "none",
  },
  rowHoverable: hoverSurface(theme.colors.surfaceSidebar, theme.colors.surfaceSidebarHover),
  rowSelected: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
    ...rowSurface(theme.colors.surfaceSidebarSelected),
  },
  line: { flex: 1, minWidth: 0 },
}));
