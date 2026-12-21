import { useCallback, useMemo, type ReactNode } from "react";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { resolveAgentLabel } from "@/agent-presentation";
import { sidebarContainerRowStyles } from "@/components/sidebar/container-row";
import { sidebarIndentStyle } from "@/components/sidebar/indent";
import { StatusHint } from "@/components/sidebar/status-key";
import { useSidebarRowDensity } from "@/components/sidebar/use-sidebar-row-density";
import { StatusMark } from "@/components/status-mark";
import { PressHighlight } from "@/components/ui/press-highlight";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { agentStateWord } from "@/utils/sidebar-agent-state";
import type { WorkspaceThreadRow } from "@/utils/workspace-agent-activity";
import { FolderPlaceIcon } from "./folder-row";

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
  const density = useSidebarRowDensity();
  const style = useMemo(
    () => [sidebarContainerRowStyles.row, density, sidebarIndentStyle(indentLevel)],
    [density, indentLevel],
  );
  const stateWord = agentStateWord(row.state, t);
  const onPress = useCallback(() => {
    onBeforeNavigate?.();
    navigateToAgent({ serverId, agentId: row.agentId });
  }, [onBeforeNavigate, row.agentId, serverId]);

  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${stateWord}`}
      testID={`folder-sidebar-thread-${row.agentId}`}
      style={style}
      onPress={onPress}
    >
      <StatusHint state={row.state} label={stateWord}>
        <StatusMark state={row.state} />
      </StatusHint>
      <Text style={sidebarContainerRowStyles.title} numberOfLines={1}>
        {title}
      </Text>
      {placeKey === null ? null : (
        <FolderPlaceIcon placeKey={placeKey} placeName={placeName} size={12} />
      )}
      {renderMenu?.(title) ?? null}
    </PressHighlight>
  );
}
