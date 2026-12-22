import { router } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { MoreVertical } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import { useProjectMenuTarget } from "@/components/sidebar-workspace-list";
import { sidebarTrailingActionStyles } from "@/components/sidebar/trailing-actions";
import { useSidebarActionSize } from "@/components/sidebar/use-sidebar-action-size";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import type { FolderSidebarActions } from "@/folders-view/model/actions";
import type { FolderTreeFolderNode, FolderViewThread } from "@/folders-view/model/rows";
import type { SidebarProjectEntry } from "@/hooks/sidebar-workspaces-view-model";
import type { Theme } from "@/styles/theme";
import { useSidebarFocusAction } from "@/sidebar-focus/context";
import { confirmDialog } from "@/utils/confirm-dialog";
import { buildProjectSettingsRoute } from "@/utils/host-routes";
import { folderMenuItems, guardFolderRemoval, type FolderMenuItemId } from "./folder-menu-model";
import {
  CLEAR_PREFERRED_PLACE_LABEL,
  FOCUS_LABEL,
  PIN_LABEL,
  SET_PREFERRED_PLACE_LABEL,
  UNPIN_LABEL,
} from "./words";

const ThemedMoreVertical = withUnistyles(MoreVertical);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export interface FolderMenuRequest {
  kind: "rename" | "move" | "set-place";
  folderId: string;
}

interface FolderMenuProps {
  node: FolderTreeFolderNode<FolderViewThread>;
  hasPlace: boolean;
  actions: FolderSidebarActions;
  onRequest: (request: FolderMenuRequest) => void;
  onFailed?: (item: FolderMenuItemId) => void;
  /** Where the Project's settings open; only a Project's own folder has one. */
  settingsTarget?: { serverId: string; projectId: string } | null;
}

/** A Project's own folder: its menu also opens the project settings, as today's project row does. */
export function ProjectFolderMenu({
  project,
  ...props
}: FolderMenuProps & { project: SidebarProjectEntry }) {
  const { settingsTarget } = useProjectMenuTarget(project);
  return <FolderMenu {...props} settingsTarget={settingsTarget} />;
}

export function FolderMenu({
  node,
  hasPlace,
  actions,
  onRequest,
  onFailed,
  settingsTarget = null,
}: FolderMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const actionSize = useSidebarActionSize();
  const { id, name } = node.folder;
  const menuLabel = t("sidebar.folders.actions.menu");
  const focusTarget = useMemo(() => ({ kind: "folder" as const, folderId: id }), [id]);
  const focus = useSidebarFocusAction(focusTarget);
  const labels: Record<FolderMenuItemId, string> = {
    focus: FOCUS_LABEL,
    "project-settings": t("sidebar.project.actions.openSettings"),
    rename: t("sidebar.folders.dialogs.rename"),
    move: t("sidebar.folders.actions.moveToFolder"),
    pin: PIN_LABEL,
    unpin: UNPIN_LABEL,
    "set-place": SET_PREFERRED_PLACE_LABEL,
    "clear-place": CLEAR_PREFERRED_PLACE_LABEL,
    remove: t("sidebar.folders.actions.delete"),
  };

  const removeFolder = useMemo(
    () =>
      guardFolderRemoval({
        confirm: () =>
          confirmDialog({
            title: t("sidebar.folders.confirmations.deleteTitle"),
            message: t("sidebar.folders.confirmations.deleteMessage", { folderName: name }),
            confirmLabel: t("sidebar.folders.confirmations.deleteConfirm"),
            cancelLabel: t("sidebar.folders.dialogs.cancel"),
            destructive: true,
          }).catch(() => {
            onFailed?.("remove");
            return false;
          }),
        remove: () => actions.removeFolder(id),
        onFailed: () => onFailed?.("remove"),
      }),
    [actions, id, name, onFailed, t],
  );

  const select = useCallback(
    (kind: FolderMenuItemId) => {
      switch (kind) {
        case "focus":
          focus?.();
          break;
        case "project-settings":
          if (settingsTarget) {
            router.navigate(
              buildProjectSettingsRoute(settingsTarget.serverId, settingsTarget.projectId),
            );
          }
          break;
        case "pin":
        case "unpin":
          if (!actions.setFolderPinned({ folderId: id, pinned: kind === "pin" })) onFailed?.(kind);
          break;
        case "clear-place":
          if (!actions.setFolderPlace(id, null)) onFailed?.(kind);
          break;
        case "remove":
          void removeFolder();
          break;
        default:
          onRequest({ kind, folderId: id });
      }
    },
    [actions, focus, id, onFailed, onRequest, removeFolder, settingsTarget],
  );

  return (
    <DropdownMenu compactMode="sheet" open={open} onOpenChange={setOpen}>
      <Tooltip delayDuration={300} enabledOnDesktop={!open}>
        <TooltipTrigger asChild passive>
          <DropdownMenuTrigger
            style={[sidebarTrailingActionStyles.kebab, actionSize]}
            accessibilityRole="button"
            accessibilityLabel={menuLabel}
            testID={`folder-sidebar-menu-${id}`}
          >
            <ThemedMoreVertical size={14} uniProps={mutedColorMapping} />
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>
          <TooltipText label={menuLabel} />
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" width={220} sheetTitle={menuLabel}>
        {folderMenuItems({
          pinned: node.pinned,
          hasPlace,
          canFocus: focus !== null,
          projectSettings: settingsTarget !== null,
        }).map((kind) => (
          <FolderMenuRow
            key={kind}
            kind={kind}
            select={select}
            folderId={id}
            label={labels[kind]}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface FolderMenuRowProps {
  kind: FolderMenuItemId;
  select: (kind: FolderMenuItemId) => void;
  folderId: string;
  label: string;
}

function FolderMenuRow({ kind, select, folderId, label }: FolderMenuRowProps) {
  const onSelect = useCallback(() => select(kind), [kind, select]);
  return (
    <DropdownMenuItem
      onSelect={onSelect}
      destructive={kind === "remove"}
      testID={`folder-sidebar-menu-${folderId}-${kind}`}
    >
      {label}
    </DropdownMenuItem>
  );
}
