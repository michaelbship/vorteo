import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/contexts/toast-context";
import {
  STARTING_PLACE_HINT,
  STARTING_PLACE_NONE,
  STARTING_PLACE_NOT_SAVED,
  STARTING_PLACE_TITLE,
  STARTING_PLACE_WAITING,
} from "@/folders-view/dialogs/words";
import { isOwnerSpace } from "@/folders-view/start/owner-directories";
import { createSidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { setStartingPlace, useThreadFoldersSupported } from "@/sidebar-folders/actions";
import { useSidebarFolderStore } from "@/sidebar-folders/store";
import { useSidebarSyncStatus } from "@/sidebar-state/use-sidebar-sync";
import { useSessionStore } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import { shortenPath } from "@/utils/shorten-path";
import {
  startingPlaceChoices,
  startingPlaceSaveState,
  type StartingPlaceChoice,
} from "./starting-place-choices";

type SaveLine =
  | { kind: "idle" }
  | { kind: "waiting"; chosen: string | null }
  | { kind: "not-saved" };

/**
 * Where a daemon's new threads start when no folder names a place: the last fallback of the start
 * sheet's resolver. Shown only when the sidebar's Host files threads. It says when a choice is not
 * saved yet, and when the Host did not keep it.
 */
export function StartingPlaceCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const supported = useThreadFoldersSupported();
  const status = useSidebarSyncStatus((state) => state.status);
  const [open, setOpen] = useState(false);
  const [save, setSave] = useState<SaveLine>({ kind: "idle" });
  const current = useSidebarFolderStore((state) => state.startingPlaces?.[serverId]?.path ?? null);
  const workspaces = useSessionStore((state) => state.sessions[serverId]?.workspaces);
  const projects = useSessionStore((state) => state.sessions[serverId]?.projects);
  const choices = useMemo(() => {
    const entries = Array.from(workspaces?.values() ?? [], (workspace) => workspace)
      .filter(isOwnerSpace)
      .map((workspace) => createSidebarWorkspaceEntry({ serverId, workspace }));
    // A registered Project with no open Space is still a directory on this daemon.
    const roots = Array.from(projects?.values() ?? [], (project) => ({
      serverId,
      workspaceDirectory: project.projectRootPath,
      workspaceDirectoryLabel: shortenPath(project.projectRootPath),
    }));
    return startingPlaceChoices([...entries, ...roots], STARTING_PLACE_NONE, current);
  }, [current, projects, serverId, workspaces]);

  useEffect(() => {
    if (save.kind !== "waiting") return;
    const result = startingPlaceSaveState({ status, stored: current, chosen: save.chosen });
    if (result === "saved") setSave({ kind: "idle" });
    if (result === "not-saved") {
      setSave({ kind: "not-saved" });
      toast.error(t("common.errors.unableToSave"));
    }
  }, [current, save, status, t, toast]);

  const choose = useCallback(
    (path: string | null) => {
      setOpen(false);
      if (setStartingPlace(serverId, path) === null) {
        setSave({ kind: "not-saved" });
        toast.error(t("common.errors.unableToSave"));
        return;
      }
      setSave({ kind: "waiting", chosen: path });
    },
    [serverId, t, toast],
  );

  if (!supported) return null;
  const currentLabel =
    choices.find((choice) => choice.path === current)?.label ?? STARTING_PLACE_NONE;

  return (
    <View style={settingsStyles.card} testID="host-page-starting-place-card">
      <View style={settingsStyles.row}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle} numberOfLines={1}>
            {STARTING_PLACE_TITLE}
          </Text>
          <Text style={settingsStyles.rowHint}>{STARTING_PLACE_HINT}</Text>
          <SaveStatus save={save} />
        </View>
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger
            accessibilityRole="button"
            accessibilityLabel={STARTING_PLACE_TITLE}
            testID="host-page-starting-place-trigger"
          >
            <Text style={settingsStyles.rowHint} numberOfLines={1}>
              {currentLabel}
            </Text>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" width={260} sheetTitle={STARTING_PLACE_TITLE}>
            {choices.map((choice) => (
              <StartingPlaceRow
                key={choice.path ?? ""}
                choice={choice}
                selected={choice.path === current}
                onChoose={choose}
              />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </View>
    </View>
  );
}

function SaveStatus({ save }: { save: SaveLine }) {
  if (save.kind === "idle") return null;
  return (
    <Text role="status" style={settingsStyles.rowHint} testID="host-page-starting-place-status">
      {save.kind === "waiting" ? STARTING_PLACE_WAITING : STARTING_PLACE_NOT_SAVED}
    </Text>
  );
}

function StartingPlaceRow({
  choice,
  selected,
  onChoose,
}: {
  choice: StartingPlaceChoice;
  selected: boolean;
  onChoose: (path: string | null) => void;
}) {
  const onSelect = useCallback(() => onChoose(choice.path), [choice.path, onChoose]);
  return (
    <DropdownMenuItem
      onSelect={onSelect}
      selected={selected}
      testID={`host-page-starting-place-${choice.path ?? "none"}`}
    >
      {choice.label}
    </DropdownMenuItem>
  );
}
