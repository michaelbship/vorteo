import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import {
  FOLDERS_SETTINGS_TITLE,
  TIDY_FOLDERS_HINT,
  TIDY_TITLE,
  UNDO_LAST_TIDY,
  UNDO_LAST_TIDY_DONE,
  UNDO_LAST_TIDY_HINT,
  UNDO_LAST_TIDY_NONE,
} from "@/folders-view/dialogs/words";
import { undoLastTidy, useTidySettling } from "@/folders-view/list/folder-sidebar-controls";
import { useFolderSidebarRequest } from "@/folders-view/list/folder-requests";
import { useTidyUndoStore } from "@/folders-view/state/tidy-undo-store";
import { useThreadFoldersSupported } from "@/sidebar-folders/actions";
import { usePanelStore } from "@/stores/panel-store";
import { settingsStyles } from "@/styles/settings";
import { archiveAwareToasts, showAfterPendingArchives } from "@/folders-view/list/toast-wait";

/**
 * "Tidy folders" and "Undo last tidy" under Appearance › Sidebar. Tidy opens the sidebar first, so
 * its dialog host is there; Undo needs no dialog. Shown only when the sidebar's Host files threads.
 */
export function FolderSidebarSettings() {
  const { t } = useTranslation();
  const toast = useToast();
  const supported = useThreadFoldersSupported();
  const isCompact = useIsCompactFormFactor();
  const hasUndo = useTidyUndoStore((state) => state.last !== null);
  const settling = useTidySettling();
  const [undoing, setUndoing] = useState(false);

  const tidy = useCallback(() => {
    usePanelStore.getState().openAgentListForLayout({ isCompact });
    useFolderSidebarRequest.getState().open({ kind: "tidy" });
  }, [isCompact]);
  const undo = useCallback(() => {
    setUndoing(true);
    void undoLastTidy()
      .then((result) => {
        if (result === "done") showAfterPendingArchives(() => toast.show(UNDO_LAST_TIDY_DONE));
        if (result === "failed") archiveAwareToasts(toast).error(t("common.errors.unableToSave"));
        return undefined;
      })
      .finally(() => setUndoing(false));
  }, [t, toast]);

  if (!supported) return null;
  return (
    <SettingsSection title={FOLDERS_SETTINGS_TITLE} testID="folder-sidebar-settings">
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{TIDY_TITLE}</Text>
            <Text style={settingsStyles.rowHint}>{TIDY_FOLDERS_HINT}</Text>
          </View>
          <Button variant="secondary" size="sm" onPress={tidy} testID="folder-settings-tidy">
            {TIDY_TITLE}
          </Button>
        </View>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{UNDO_LAST_TIDY}</Text>
            <Text style={settingsStyles.rowHint}>
              {hasUndo ? UNDO_LAST_TIDY_HINT : UNDO_LAST_TIDY_NONE}
            </Text>
          </View>
          <Button
            variant="secondary"
            size="sm"
            onPress={undo}
            disabled={!hasUndo || settling || undoing}
            testID="folder-settings-undo-tidy"
          >
            {UNDO_LAST_TIDY}
          </Button>
        </View>
      </View>
    </SettingsSection>
  );
}
