import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, AdaptiveTextInput } from "@/components/adaptive-modal-sheet";
import { ActionFooter, ActionFooterLeading } from "@/components/ui/action-footer";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import type { FolderSidebarActions } from "@/folders-view/model/actions";
import { FOLDER_SAVE_FAILED } from "./words";

interface NewFolderDialogProps {
  parentId: string | null;
  actions: FolderSidebarActions;
  onClose: () => void;
}

export function NewFolderDialog({ parentId, actions, onClose }: NewFolderDialogProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);
  const name = draft.trim();
  const nameLabel = t("sidebar.folders.dialogs.namePlaceholder");

  const changeName = useCallback((value: string) => {
    setDraft(value);
    setFailed(false);
  }, []);

  const createFolder = useCallback(() => {
    if (name.length === 0) return;
    if (actions.newFolder({ parentId, name }) === null) {
      setFailed(true);
      return;
    }
    onClose();
  }, [actions, name, onClose, parentId]);

  const header = useMemo(() => ({ title: t("sidebar.folders.dialogs.createTitle") }), [t]);
  const footer = useMemo(
    () => (
      <ActionFooter>
        <ActionFooterLeading>
          <Button variant="ghost" onPress={onClose}>
            {t("sidebar.folders.dialogs.cancel")}
          </Button>
        </ActionFooterLeading>
        <Button
          onPress={createFolder}
          disabled={name.length === 0}
          testID="folder-sidebar-create-submit"
        >
          {t("sidebar.folders.dialogs.create")}
        </Button>
      </ActionFooter>
    ),
    [createFolder, name, onClose, t],
  );

  return (
    <AdaptiveModalSheet
      visible
      header={header}
      footer={footer}
      onClose={onClose}
      testID="folder-sidebar-create-modal"
    >
      <View style={styles.body}>
        <AdaptiveTextInput
          initialValue=""
          onChangeText={changeName}
          onSubmitEditing={createFolder}
          placeholder={nameLabel}
          accessibilityLabel={nameLabel}
          maxLength={200}
          autoFocus={isWeb}
          style={styles.input}
          testID="folder-sidebar-create-input"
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
  body: { gap: theme.spacing[3], padding: theme.spacing[4] },
  input: {
    backgroundColor: theme.colors.surface0,
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    fontSize: theme.fontSize.base,
  },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.base },
}));
