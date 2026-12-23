import { Fragment, type ReactNode } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { resolveAgentLabel } from "@/agent-presentation";
import { ThreadOutlineRow, useOpenThread } from "@/components/sidebar/thread-outline";
import { WorkspaceThreadLine } from "@/components/sidebar/workspace-thread-rows";
import { useLayoutSetting } from "@/layout-settings/use-layout-setting";
import { useSessionStore } from "@/stores/session-store";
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
  const controls = (
    <Fragment>
      <ThreadChecklistMark serverId={serverId} agentId={row.agentId} />
      {placeKey === null ? null : (
        <FolderPlaceIcon placeKey={placeKey} placeName={placeName} size={12} />
      )}
      {renderMenu?.(title) ?? null}
    </Fragment>
  );
  const line = { serverId, row, indentLevel, onBeforeNavigate };
  if (outlined) {
    return (
      <OutlinedFolderThread {...line} nested={nested}>
        {controls}
      </OutlinedFolderThread>
    );
  }
  return (
    <View style={styles.row}>
      <View style={styles.line}>
        <WorkspaceThreadLine {...line} />
      </View>
      {controls}
    </View>
  );
}

/** The line as an outline row; only this one follows which thread is on screen. */
function OutlinedFolderThread({
  nested,
  children,
  ...line
}: Pick<FolderThreadLineProps, "serverId" | "row" | "indentLevel" | "onBeforeNavigate"> & {
  nested: boolean;
  /** The controls beside the line. */
  children: ReactNode;
}) {
  const { serverId, row, indentLevel, onBeforeNavigate } = line;
  const workspaceId =
    useSessionStore((state) => state.sessions[serverId]?.agents.get(row.agentId)?.workspaceId) ??
    "";
  const openThread = useOpenThread({ serverId, workspaceId });
  return (
    <ThreadOutlineRow
      serverId={serverId}
      workspaceId={workspaceId}
      agentId={row.agentId}
      indentLevel={indentLevel}
      open={openThread}
      rail={nested}
      trailing={children}
      onBeforeNavigate={onBeforeNavigate}
    >
      {({ lit }) => <WorkspaceThreadLine {...line} lit={lit} />}
    </ThreadOutlineRow>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  line: { flex: 1, minWidth: 0 },
}));
