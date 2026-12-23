import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { ProjectIconView } from "@/components/project-icon-view";
import { sidebarContainerRowStyles } from "@/components/sidebar/container-row";
import { sidebarIndentStyle } from "@/components/sidebar/indent";
import {
  SidebarFolderIcon,
  SidebarLeadingSlot,
  SIDEBAR_LEADING_HOVER_GROUP,
} from "@/components/sidebar/leading-slot";
import { SidebarCountBadge } from "@/components/sidebar/sidebar-count-badge";
import { StatusHint } from "@/components/sidebar/status-key";
import { sidebarTrailingActionStyles } from "@/components/sidebar/trailing-actions";
import { useSidebarRowDensity } from "@/components/sidebar/use-sidebar-row-density";
import { StatusMark } from "@/components/status-mark";
import { FadingSingleLineText } from "@/components/ui/fading-single-line-text";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { FolderRollup } from "@/folders-view/model/rollup";
import type { FolderTreeFolderNode } from "@/folders-view/model/rows";
import { useLayoutSetting } from "@/layout-settings/use-layout-setting";
import { useSidebarRowFocus } from "@/sidebar-focus/context";
import { SidebarFocusButton } from "@/sidebar-focus/focus-button";
import type { SidebarFocusTarget } from "@/sidebar-focus/model";
import { hoverGroup, hoverSurface } from "@/styles/hover";
import { agentStateWord, type SidebarStatusKeyState } from "@/utils/sidebar-agent-state";
import { useVortonTouch } from "@/vorton-touch";
import type { FolderSidebarThread } from "../state/folder-view-threads";

const projectIconFallbackText = { fontSize: 9 };
const projectNameSegmenter =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

export function FolderPlaceIcon({
  placeKey,
  placeName,
  size,
}: {
  placeKey: string;
  placeName: string;
  size: 12 | 16;
}) {
  const name = placeName.trimStart();
  const firstGrapheme = projectNameSegmenter?.segment(name).containing(0)?.segment;
  const initial = firstGrapheme ?? name[Symbol.iterator]().next().value ?? "";
  return (
    <ProjectIconView
      iconDataUri={null}
      initial={initial.toUpperCase()}
      projectViewKey={placeKey}
      size={size}
      textStyle={projectIconFallbackText}
    />
  );
}

interface FolderRowProps {
  node: FolderTreeFolderNode<FolderSidebarThread>;
  depth: number;
  rollup: FolderRollup<SidebarStatusKeyState> | undefined;
  placeKey: string | null;
  placeName: string;
  onToggle: () => void;
  newButton: ReactNode;
  menu: ReactNode;
}

export function FolderRow({
  node,
  depth,
  rollup,
  placeKey,
  placeName,
  onToggle,
  newButton,
  menu,
}: FolderRowProps) {
  const { t } = useTranslation();
  const density = useSidebarRowDensity();
  const touch = useVortonTouch();
  const rowStyle = useMemo(
    () => [
      sidebarContainerRowStyles.row,
      styles.leadingHoverGroup,
      density,
      sidebarIndentStyle(depth),
      !touch && styles.rowHoverable,
    ],
    [density, depth, touch],
  );
  const accessibilityState = useMemo(() => ({ expanded: !node.collapsed }), [node.collapsed]);
  const [isHovered, setIsHovered] = useState(false);
  const hover = useCallback(() => setIsHovered(true), []);
  const leave = useCallback(() => setIsHovered(false), []);
  const focusTarget = useMemo<SidebarFocusTarget>(
    () => ({ kind: "folder", folderId: node.folder.id }),
    [node.folder.id],
  );
  const rowFocus = useSidebarRowFocus({ target: focusTarget, isHovered });
  const state = rollup?.state ?? null;
  const count = rollup?.threadCount ?? 0;
  // The row's controls sit beside its button, never inside it, so pressing one never folds it.
  return (
    <View style={rowStyle} onPointerEnter={hover} onPointerLeave={leave}>
      <PressHighlight
        accessibilityRole="button"
        accessibilityState={accessibilityState}
        testID={`folder-sidebar-folder-${node.folder.id}`}
        style={sidebarContainerRowStyles.main}
        onPress={onToggle}
      >
        <SidebarLeadingSlot chevron={node.collapsed ? "expand" : "collapse"} cssHover>
          {placeKey === null ? (
            <SidebarFolderIcon cssHover />
          ) : (
            <FolderPlaceIcon placeKey={placeKey} placeName={placeName} size={16} />
          )}
        </SidebarLeadingSlot>
        <FolderName folderId={node.folder.id} name={node.folder.name} />
        {state === null ? null : (
          <StatusHint state={state} label={agentStateWord(state, t)}>
            <StatusMark state={state} />
          </StatusHint>
        )}
        {count > 0 ? (
          <SidebarCountBadge label={String(count)} accessibilityLabel={String(count)} />
        ) : null}
      </PressHighlight>
      <View
        style={[sidebarTrailingActionStyles.rail, touch && sidebarTrailingActionStyles.railTouch]}
      >
        {rowFocus.buttonAction ? (
          <SidebarFocusButton
            name={node.folder.name}
            onPress={rowFocus.buttonAction}
            testID={`folder-sidebar-focus-${node.folder.id}`}
          />
        ) : null}
        {newButton}
        {menu}
      </View>
    </View>
  );
}

/** With thread rows as marks a long name fades at its edge, as Project and Space names do. */
function FolderName({ folderId, name }: { folderId: string; name: string }) {
  if (useLayoutSetting("sidebarRows") === "mark") {
    return (
      <FadingSingleLineText
        containerStyle={styles.nameClip}
        style={sidebarContainerRowStyles.title}
        testID={`folder-sidebar-folder-name-${folderId}`}
      >
        {name}
      </FadingSingleLineText>
    );
  }
  return (
    <Text style={sidebarContainerRowStyles.title} numberOfLines={1}>
      {name}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  nameClip: { flexShrink: 1, minWidth: 0 },
  leadingHoverGroup: hoverGroup(SIDEBAR_LEADING_HOVER_GROUP),
  rowHoverable: hoverSurface(theme.colors.surfaceSidebar, theme.colors.surfaceSidebarHover),
}));
