import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { Text, View } from "react-native";
import { createPortal } from "react-dom";
import { useBottomSheetModalInternal } from "@gorhom/bottom-sheet";
import { Portal } from "@gorhom/portal";
import { StyleSheet, UnistylesRuntime } from "react-native-unistyles";
import { ChevronsRight } from "lucide-react-native";
import { useWindowDimensions } from "@/appearance/interface-geometry";
import { getInterfaceScale } from "@/appearance/interface-zoom";
import { SidebarCountBadge } from "@/components/sidebar/sidebar-count-badge";
import { SidebarFolderIcon } from "@/components/sidebar/leading-slot";
import { SidebarInsetContext } from "@/components/sidebar/sidebar-separator";
import {
  SIDEBAR_EXPAND_NEEDS_ROOM,
  SidebarCanExpandContext,
  SidebarWidthContext,
} from "@/components/sidebar/sidebar-width";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { useIsCompactFormFactor } from "@/constants/layout";
import { FloatingSurface } from "@/components/ui/floating";
import { ScrollView } from "@/components/ui/scroll-view";
import { isWeb } from "@/constants/platform";
import type { DirectoryMarks } from "@/folders-view/model/directory-mark";
import type { FolderRailEntry } from "@/folders-view/model/rail";
import type { FolderRollup } from "@/folders-view/model/rollup";
import type {
  FolderTreeFolderNode,
  FolderTreeNode,
  FolderViewRow,
} from "@/folders-view/model/rows";
import type { SidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { useHoverSafeZone } from "@/hooks/use-hover-safe-zone";
import { hasActiveOverlay, useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";
import { getOverlayRoot, OVERLAY_Z, OverlayLayerProvider } from "@/lib/overlay-root";
import type { SidebarStatusKeyState } from "@/utils/sidebar-agent-state";
import { useVortonTouch } from "@/vorton-touch";
import type { FolderSidebarThread } from "../state/folder-view-threads";
import { FolderPlaceIcon, FolderRow } from "./folder-row";
import { FolderThreadLine } from "./folder-thread-line";

export interface FolderRailPreviewData {
  folders: ReadonlyMap<string, FolderTreeFolderNode<FolderSidebarThread>>;
  rollups: ReadonlyMap<string, FolderRollup<SidebarStatusKeyState>>;
  marks: DirectoryMarks;
  workspaceEntries: ReadonlyMap<string, SidebarWorkspaceEntry>;
  placeNames: ReadonlyMap<string, string>;
}

function subscribeTheme(listener: () => void) {
  return StyleSheet.addChangeListener(listener);
}

function readIsClassicTheme(): boolean {
  return UnistylesRuntime.themeName ? UnistylesRuntime.getTheme().appearance !== null : true;
}

export function useIsClassicTheme(): boolean {
  return useSyncExternalStore(subscribeTheme, readIsClassicTheme, () => true);
}

/**
 * Flattens one folder's children for the floating rail preview. The hovered top-level folder is
 * always shown expanded inside its preview; nested subfolders follow `collapsedIds`.
 */
function flattenFolderPreviewChildren(
  root: FolderTreeFolderNode<FolderSidebarThread>,
  collapsedIds: ReadonlySet<string>,
): FolderViewRow<FolderSidebarThread>[] {
  const rows: FolderViewRow<FolderSidebarThread>[] = [];
  const walk = (
    nodes: readonly FolderTreeNode<FolderSidebarThread>[],
    depth: number,
    under: string | null,
  ) => {
    for (const node of nodes) {
      if (node.kind === "folder") {
        const collapsed = collapsedIds.has(node.folder.id);
        rows.push({
          kind: "folder",
          key: node.key,
          depth,
          node: { ...node, collapsed },
        });
        if (!collapsed) walk(node.children, depth + 1, null);
        continue;
      }
      rows.push({ kind: "thread", key: node.key, depth, node, under });
      if (node.helpers.length > 0) walk(node.helpers, depth + 1, node.key);
    }
  };
  walk(root.children, 0, null);
  return rows;
}

function initialNestedCollapsed(root: FolderTreeFolderNode<FolderSidebarThread>): Set<string> {
  const collapsed = new Set<string>();
  const walk = (nodes: readonly FolderTreeNode<FolderSidebarThread>[]) => {
    for (const node of nodes) {
      if (node.kind !== "folder") continue;
      if (node.collapsed) collapsed.add(node.folder.id);
      walk(node.children);
    }
  };
  walk(root.children);
  return collapsed;
}

function PreviewSubfolderRow({
  node,
  depth,
  rollup,
  placeKey,
  placeName,
  onToggleFolder,
}: {
  node: FolderTreeFolderNode<FolderSidebarThread>;
  depth: number;
  rollup: FolderRollup<SidebarStatusKeyState> | undefined;
  placeKey: string | null;
  placeName: string;
  onToggleFolder: (folderId: string) => void;
}) {
  const folderId = node.folder.id;
  const onToggle = useCallback(() => onToggleFolder(folderId), [folderId, onToggleFolder]);
  return (
    <FolderRow
      node={node}
      depth={depth}
      rollup={rollup}
      placeKey={placeKey}
      placeName={placeName}
      onToggle={onToggle}
      newButton={null}
      menu={null}
    />
  );
}

function FolderRailPreviewBody({
  folder,
  previewData,
  width,
  onNavigate,
  onContentSizeChange,
}: {
  folder: FolderTreeFolderNode<FolderSidebarThread>;
  previewData: FolderRailPreviewData;
  width: number;
  onNavigate: () => void;
  onContentSizeChange: (width: number, height: number) => void;
}) {
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() =>
    initialNestedCollapsed(folder),
  );
  const toggleSubfolder = useCallback((folderId: string) => {
    setCollapsedIds((previous) => {
      const next = new Set(previous);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }, []);
  const workspaceBySpaceKey = useMemo(() => {
    const map = new Map<string, SidebarWorkspaceEntry>();
    for (const entry of previewData.workspaceEntries.values()) {
      map.set(`${entry.serverId}:${entry.workspaceId}`, entry);
    }
    return map;
  }, [previewData.workspaceEntries]);
  const rows = useMemo(
    () => flattenFolderPreviewChildren(folder, collapsedIds),
    [collapsedIds, folder],
  );

  return (
    <SidebarWidthContext.Provider value={width}>
      <SidebarInsetContext.Provider value={2}>
        <ScrollView
          style={styles.list}
          contentContainerStyle={styles.listContent}
          onContentSizeChange={onContentSizeChange}
          showsVerticalScrollIndicator={false}
          testID={`folder-rail-preview-list-${folder.folder.id}`}
        >
          {rows.length === 0 ? (
            <Text style={styles.empty} testID="folder-rail-preview-empty">
              Empty folder
            </Text>
          ) : (
            rows.map((item) => {
              if (item.kind === "folder") {
                const { id } = item.node.folder;
                const placeKey = previewData.marks.folders.get(id) ?? null;
                const placeName =
                  placeKey === null ? "" : (previewData.placeNames.get(placeKey) ?? "");
                return (
                  <PreviewSubfolderRow
                    key={item.key}
                    node={item.node}
                    depth={item.depth}
                    rollup={previewData.rollups.get(id)}
                    placeKey={placeKey}
                    placeName={placeName}
                    onToggleFolder={toggleSubfolder}
                  />
                );
              }
              const { thread } = item.node;
              const placeKey = previewData.marks.threads.has(item.key) ? thread.directoryKey : null;
              const placeName =
                placeKey === null ? "" : (previewData.placeNames.get(placeKey) ?? "");
              const workspace = workspaceBySpaceKey.get(`${thread.serverId}:${thread.spaceId}`);
              return (
                <FolderThreadLine
                  key={item.key}
                  serverId={thread.serverId}
                  row={thread.row}
                  indentLevel={item.depth}
                  nested={item.depth > 0}
                  placeKey={placeKey}
                  placeName={placeName}
                  workspace={workspace}
                  onBeforeNavigate={onNavigate}
                />
              );
            })
          )}
        </ScrollView>
      </SidebarInsetContext.Provider>
    </SidebarWidthContext.Provider>
  );
}

const ROW_PREVIEW_WIDTH = 300;
const NO_FOLDERS: FolderRailPreviewData["folders"] = new Map();
function ignoreSize(): void {}
function ignoreNavigate(): void {}

/**
 * The same contents panel for a folder row in the expanded sidebar, in classic themes: hovering
 * a folder's name shows its subfolders and threads beside the row, and they can be pressed.
 */
export function FolderRowHoverCard({
  folder,
  previewData,
  children,
}: {
  folder: FolderTreeFolderNode<FolderSidebarThread>;
  previewData: Omit<FolderRailPreviewData, "folders">;
  /** The folder's row. Optional only so the list can pass it as an element child. */
  children?: ReactElement;
}): ReactElement | null {
  const classic = useIsClassicTheme();
  const compact = useIsCompactFormFactor();
  const touch = useVortonTouch();
  const data = useMemo(() => ({ ...previewData, folders: NO_FOLDERS }), [previewData]);
  // An empty folder has nothing to show, and a narrow window has no room beside the sidebar.
  if (!children) return null;
  if (!isWeb || compact || !classic || folder.children.length === 0) return children;
  return (
    <HoverCard mouseOnly={touch}>
      <HoverCardTrigger>{children}</HoverCardTrigger>
      <HoverCardContent
        placement="right"
        accessibilityLabel={`${folder.folder.name} contents`}
        testID={`folder-row-preview-${folder.folder.id}`}
        style={styles.rowPreview}
      >
        <Text style={styles.rowPreviewTitle} numberOfLines={1}>
          {folder.folder.name}
        </Text>
        <FolderRailPreviewBody
          folder={folder}
          previewData={data}
          width={ROW_PREVIEW_WIDTH - 16}
          onNavigate={ignoreNavigate}
          onContentSizeChange={ignoreSize}
        />
      </HoverCardContent>
    </HoverCard>
  );
}

/**
 * Interactive floating flyout for a folder tile in the compact sidebar rail across classic themes.
 * Hovering reveals the folder's subfolders and clickable threads inside a borderless floating
 * panel with a cursor safe-zone bridge; clicking opens the folder in the expanded sidebar (or pins
 * the flyout when the window is too narrow to expand).
 */
export function FolderRailPreview({
  entry,
  icon,
  folder,
  previewData,
  onSelect,
}: {
  entry: FolderRailEntry;
  icon: ReactElement;
  folder: FolderTreeFolderNode<FolderSidebarThread>;
  previewData: FolderRailPreviewData;
  onSelect: (folderId: string) => void;
}) {
  const bottomSheetInternal = useBottomSheetModalInternal(true);
  const triggerRef = useRef<View>(null);
  const contentRef = useRef<View>(null);
  const restoringFocus = useRef(false);
  const pinned = useRef(false);
  const request = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number; centerY: number } | null>(null);
  const [contentHeight, setContentHeight] = useState(0);
  const measureContent = useCallback(
    (_width: number, height: number) => setContentHeight(height),
    [],
  );
  const touch = useVortonTouch();
  const canExpand = useContext(SidebarCanExpandContext);
  const { width, height } = useWindowDimensions();

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const close = useCallback(() => {
    clear();
    request.current += 1;
    pinned.current = false;
    setAnchor(null);
  }, [clear]);
  const open = useCallback(() => {
    clear();
    const current = ++request.current;
    triggerRef.current?.measureInWindow((x, y, w, h) => {
      if (current === request.current) {
        setAnchor({
          x: (x + w) / getInterfaceScale() + 8,
          y: y / getInterfaceScale(),
          centerY: (y + h / 2) / getInterfaceScale(),
        });
      }
    });
  }, [clear]);
  const leave = useCallback(() => {
    clear();
    timer.current = setTimeout(() => {
      if (pinned.current || (isWeb && hasActiveOverlay())) return;
      if (isWeb) {
        const focused = document.activeElement;
        if (
          [triggerRef, contentRef].some((ref) =>
            (ref.current as unknown as HTMLElement | null)?.contains(focused),
          )
        ) {
          return;
        }
      }
      close();
    }, 250);
  }, [clear, close]);
  const enter = useCallback(() => {
    if (!touch && !restoringFocus.current) open();
  }, [touch, open]);

  useHoverSafeZone({
    enabled: Boolean(anchor) && !touch,
    triggerRef,
    contentRef,
    onEnterSafeZone: clear,
    onLeaveSafeZone: leave,
  });
  useEffect(() => clear, [clear]);
  useEffect(() => close(), [width, height, close]);

  const handleOverlayKey = useCallback(
    (event: KeyboardInputEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        restoringFocus.current = true;
        (triggerRef.current as unknown as HTMLElement | null)
          ?.querySelector<HTMLElement>("button")
          ?.focus();
        restoringFocus.current = false;
        return true;
      }
      return false;
    },
    [close],
  );
  const setOverlayScope = useOverlayRegistration({
    active: isWeb && Boolean(anchor),
    layer: OVERLAY_Z.floating,
    onKeyDown: handleOverlayKey,
    focusBehavior: "none",
    keys: ["Escape"],
  });

  useEffect(() => {
    if (!isWeb || !anchor) return undefined;
    const outside = (event: Event) => {
      if (hasActiveOverlay()) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      const contains = (ref: typeof triggerRef) =>
        (ref.current as unknown as HTMLElement | null)?.contains(target);
      if (!contains(triggerRef) && !contains(contentRef)) close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [anchor, close]);

  const selectFolder = useCallback(() => {
    close();
    onSelect(entry.folderId);
  }, [close, entry.folderId, onSelect]);
  const handleTilePress = useCallback(() => {
    if (!touch && canExpand) {
      selectFolder();
      return;
    }
    pinned.current = true;
    open();
  }, [canExpand, open, selectFolder, touch]);

  const rollup = previewData.rollups.get(entry.folderId);
  const threadCount = rollup?.threadCount ?? 0;
  const placeName =
    entry.placeKey === null ? "" : (previewData.placeNames.get(entry.placeKey) ?? "");
  const headerIcon =
    entry.placeKey !== null && placeName.trim() !== "" ? (
      <FolderPlaceIcon placeKey={entry.placeKey} placeName={placeName} size={16} />
    ) : (
      <SidebarFolderIcon />
    );

  // Header (~36), footer (~40), padding & gaps (~34) around the scrollable list.
  const previewHeight = Math.min(480, height - 24, contentHeight ? contentHeight + 114 : 320);
  const previewWidth = Math.min(360, width - 16);
  const frame = useMemo(
    () => ({
      position: "absolute" as const,
      left: Math.max(8, Math.min(anchor?.x ?? 8, width - previewWidth - 8)),
      top: Math.max(8, Math.min(anchor?.y ?? 8, height - previewHeight - 8)),
    }),
    [anchor, width, height, previewWidth, previewHeight],
  );
  const tailStyle = {
    top: Math.max(16, Math.min((anchor?.centerY ?? 0) - frame.top - 5, previewHeight - 26)),
  };

  const overlay = anchor ? (
    <View ref={setOverlayScope} style={styles.overlay}>
      <FloatingSurface
        ref={contentRef}
        style={[styles.card, { width: previewWidth, height: previewHeight }]}
        frameStyle={frame}
        onPointerEnter={clear}
        onPointerLeave={leave}
        accessibilityRole="none"
        accessibilityLabel={`${entry.name} contents`}
        testID={`folder-rail-preview-${entry.folderId}`}
      >
        <View testID="folder-rail-tail" style={[styles.tail, tailStyle]} />
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            {headerIcon}
            <Text style={styles.headerTitle} numberOfLines={1}>
              {entry.name}
            </Text>
          </View>
          {threadCount > 0 ? (
            <SidebarCountBadge
              label={String(threadCount)}
              accessibilityLabel={String(threadCount)}
            />
          ) : null}
        </View>
        <OverlayLayerProvider layer={OVERLAY_Z.floating}>
          <FolderRailPreviewBody
            folder={folder}
            previewData={previewData}
            width={previewWidth - 16}
            onNavigate={close}
            onContentSizeChange={measureContent}
          />
        </OverlayLayerProvider>
        <Button
          variant="ghost"
          leftIcon={ChevronsRight}
          onPress={selectFolder}
          disabled={!canExpand}
          testID="folder-rail-show-in-sidebar"
        >
          {canExpand ? "Show folder in sidebar" : SIDEBAR_EXPAND_NEEDS_ROOM}
        </Button>
      </FloatingSurface>
    </View>
  ) : null;

  let portal: ReactNode = null;
  if (overlay) {
    portal = isWeb ? (
      createPortal(overlay, getOverlayRoot())
    ) : (
      <Portal hostName={bottomSheetInternal?.hostName}>{overlay}</Portal>
    );
  }

  return (
    <View ref={triggerRef} collapsable={false} onPointerEnter={enter} onPointerLeave={leave}>
      <Button
        variant="ghost"
        leftIcon={icon}
        accessibilityLabel={threadCount > 0 ? `${entry.name}, ${threadCount} threads` : entry.name}
        onPress={handleTilePress}
        onFocus={enter}
        style={styles.tile}
        testID={`folder-rail-${entry.folderId}`}
      />
      {portal}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  tile: { width: 44, height: 44, paddingHorizontal: 0 },
  overlay: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: OVERLAY_Z.floating,
    pointerEvents: "box-none",
  },
  card: {
    padding: 8,
    gap: 6,
    borderRadius: theme.borderRadius["2xl"],
    borderWidth: 1,
    borderColor: theme.colors.popoverBorder,
    backgroundColor: theme.colors.popover,
    pointerEvents: "auto",
    ...theme.shadow.md,
  },
  tail: {
    position: "absolute",
    left: -5,
    width: 10,
    height: 10,
    backgroundColor: theme.colors.popover,
    borderColor: theme.colors.popoverBorder,
    borderLeftWidth: 1,
    borderBottomWidth: 1,
    transform: [{ rotate: "45deg" }],
    pointerEvents: "none",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flex: 1,
    minWidth: 0,
  },
  rowPreview: {
    width: ROW_PREVIEW_WIDTH,
    maxHeight: 420,
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.popover,
    borderWidth: theme.colors.popoverBorder === "transparent" ? 0 : 1,
    borderColor: theme.colors.popoverBorder,
  },
  rowPreviewTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    paddingHorizontal: theme.spacing[2],
    paddingBottom: theme.spacing[1],
  },
  headerTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    flexShrink: 1,
  },
  list: {
    flex: 1,
    minHeight: 0,
  },
  listContent: {
    paddingBottom: theme.spacing[1],
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[3],
  },
}));
