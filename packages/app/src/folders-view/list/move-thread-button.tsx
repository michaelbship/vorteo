import { useCallback, useMemo } from "react";
import { FolderInput } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import { sidebarTrailingActionStyles } from "@/components/sidebar/trailing-actions";
import { useSidebarActionSize } from "@/components/sidebar/use-sidebar-action-size";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { ThreadRef } from "@/folders-view/model/tree-wire";
import type { Theme } from "@/styles/theme";

const ThemedFolderInput = withUnistyles(FolderInput);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

interface MoveThreadButtonProps {
  serverId: string;
  threadId: string;
  title: string;
  onMove: (thread: ThreadRef, title: string) => void;
}

/** The docked thread line's "Move to folder" control; its other actions are in the right-click menu. */
export function MoveThreadButton({ serverId, threadId, title, onMove }: MoveThreadButtonProps) {
  const { t } = useTranslation();
  const actionSize = useSidebarActionSize();
  const style = useMemo(() => [sidebarTrailingActionStyles.kebab, actionSize], [actionSize]);
  const onPress = useCallback(
    () => onMove({ serverId, threadId }, title),
    [onMove, serverId, threadId, title],
  );
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={t("sidebar.folders.actions.moveToFolder")}
      testID={`folder-sidebar-move-thread-${threadId}`}
      style={style}
      onPress={onPress}
    >
      <ThemedFolderInput size={14} uniProps={mutedColorMapping} />
    </PressHighlight>
  );
}
