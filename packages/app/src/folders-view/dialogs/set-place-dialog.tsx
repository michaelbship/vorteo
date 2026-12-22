import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { ActionFooter, ActionFooterLeading } from "@/components/ui/action-footer";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import type { FolderSidebarActions } from "@/folders-view/model/actions";
import type { TreeFolder, TreeState } from "@/folders-view/model/tree-wire";
import { placeKey, placeOptions } from "./folder-menu-model";
import { FOLDER_SAVE_FAILED, SET_PREFERRED_PLACE_LABEL } from "./words";

type FolderPlace = TreeState["folderPlaces"][string];

export interface PlaceDirectory extends FolderPlace {
  label: string;
}

interface SetPlaceDialogProps {
  folder: TreeFolder;
  directories: readonly PlaceDirectory[];
  current: FolderPlace | null;
  actions: FolderSidebarActions;
  onClose: () => void;
}

const HEADER = { title: SET_PREFERRED_PLACE_LABEL };

export function SetPlaceDialog({
  folder,
  directories,
  current,
  actions,
  onClose,
}: SetPlaceDialogProps) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState(() => (current === null ? null : placeKey(current)));
  const [failed, setFailed] = useState(false);
  const options = useMemo(() => placeOptions(directories, current), [directories, current]);
  const choose = useCallback((id: string | null) => {
    setSelected(id);
    setFailed(false);
  }, []);
  const selectedOption = options.find((option) => option.id === selected) ?? null;

  const save = useCallback(() => {
    if (selectedOption === null) return;
    const { serverId, path } = selectedOption.directory;
    if (!actions.setFolderPlace(folder.id, { serverId, path })) {
      setFailed(true);
      return;
    }
    onClose();
  }, [actions, folder.id, onClose, selectedOption]);

  const footer = useMemo(
    () => (
      <ActionFooter>
        <ActionFooterLeading>
          <Button variant="ghost" onPress={onClose}>
            {t("sidebar.folders.dialogs.cancel")}
          </Button>
        </ActionFooterLeading>
        <Button
          onPress={save}
          disabled={selectedOption === null}
          testID="folder-sidebar-place-save"
        >
          {t("common.actions.save")}
        </Button>
      </ActionFooter>
    ),
    [onClose, save, selectedOption, t],
  );

  return (
    <AdaptiveModalSheet
      visible
      header={HEADER}
      footer={footer}
      onClose={onClose}
      testID="folder-sidebar-place-modal"
    >
      <View style={styles.body}>
        <SelectField
          label={SET_PREFERRED_PLACE_LABEL}
          value={selected}
          selectedDisplay={selectedOption}
          options={options}
          onChange={choose}
          size="md"
          placeholder={t("common.actions.select")}
          emptyText={t("common.empty.noResults")}
          field={false}
          triggerTestID="folder-sidebar-place-directory"
        />
        {failed ? (
          <Text role="alert" style={styles.error}>
            {FOLDER_SAVE_FAILED}
          </Text>
        ) : null}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { flex: 1, gap: theme.spacing[3], padding: theme.spacing[4] },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.base },
}));
