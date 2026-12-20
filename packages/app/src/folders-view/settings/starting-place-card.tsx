import { useCallback, useMemo, useState } from "react";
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
  STARTING_PLACE_TITLE,
} from "@/folders-view/dialogs/words";
import { setStartingPlace, useThreadFoldersSupported } from "@/sidebar-folders/actions";
import { useSidebarFolderStore } from "@/sidebar-folders/store";
import { createSidebarWorkspaceEntry } from "@/hooks/sidebar-workspaces-view-model";
import { useSessionStore } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import { startingPlaceChoices, type StartingPlaceChoice } from "./starting-place-choices";

/**
 * Where a daemon's new threads start when no folder names a place: the last fallback of the start
 * sheet's resolver. Shown only when the sidebar's Host files threads.
 */
export function StartingPlaceCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const supported = useThreadFoldersSupported();
  const [open, setOpen] = useState(false);
  const current = useSidebarFolderStore((state) => state.startingPlaces?.[serverId]?.path ?? null);
  const workspaces = useSessionStore((state) => state.sessions[serverId]?.workspaces);
  const choices = useMemo(
    () =>
      startingPlaceChoices(
        Array.from(workspaces?.values() ?? [], (workspace) =>
          createSidebarWorkspaceEntry({ serverId, workspace }),
        ),
        STARTING_PLACE_NONE,
      ),
    [serverId, workspaces],
  );
  const choose = useCallback(
    (path: string | null) => {
      setOpen(false);
      if (setStartingPlace(serverId, path) === null) toast.error(t("common.errors.unableToSave"));
    },
    [serverId, t, toast],
  );

  if (!supported) return null;
  const currentLabel = choices.find((choice) => choice.path === current)?.label ?? current;

  return (
    <View style={settingsStyles.card} testID="host-page-starting-place-card">
      <View style={settingsStyles.row}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle} numberOfLines={1}>
            {STARTING_PLACE_TITLE}
          </Text>
          <Text style={settingsStyles.rowHint}>{STARTING_PLACE_HINT}</Text>
        </View>
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger
            accessibilityRole="button"
            accessibilityLabel={STARTING_PLACE_TITLE}
            testID="host-page-starting-place-trigger"
          >
            <Text style={settingsStyles.rowHint}>{currentLabel ?? STARTING_PLACE_NONE}</Text>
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
