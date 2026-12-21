import type { ReactNode } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { resolveAgentLabel } from "@/agent-presentation";
import { WorkspaceThreadLine } from "@/components/sidebar/workspace-thread-rows";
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
  /** The line's trailing controls, given the title the line shows. */
  renderMenu?: (title: string) => ReactNode;
}

/**
 * A thread in the folder sidebar: the existing sidebar's thread line, with its checklist progress,
 * place and menu beside it. They sit outside the line's button, so pressing a control never opens the thread.
 */
export function FolderThreadLine({
  serverId,
  row,
  indentLevel,
  placeKey,
  placeName,
  onBeforeNavigate,
  renderMenu,
}: FolderThreadLineProps) {
  const { t } = useTranslation();
  const title = resolveAgentLabel(row.title) ?? t("sidebar.threads.untitled");
  return (
    <View style={styles.row}>
      <View style={styles.line}>
        <WorkspaceThreadLine
          serverId={serverId}
          row={row}
          indentLevel={indentLevel}
          onBeforeNavigate={onBeforeNavigate}
        />
      </View>
      <ThreadChecklistMark serverId={serverId} agentId={row.agentId} />
      {placeKey === null ? null : (
        <FolderPlaceIcon placeKey={placeKey} placeName={placeName} size={12} />
      )}
      {renderMenu?.(title) ?? null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  line: { flex: 1, minWidth: 0 },
}));
