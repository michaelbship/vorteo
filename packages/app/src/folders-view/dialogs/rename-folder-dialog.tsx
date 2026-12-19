import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AdaptiveRenameModal } from "@/components/rename-modal";
import type { FolderSidebarActions } from "@/folders-view/model/actions";
import type { TreeFolder } from "@/folders-view/model/tree-wire";

interface RenameFolderDialogProps {
  folder: TreeFolder;
  actions: FolderSidebarActions;
  onClose: () => void;
  onFailed?: (what: "rename") => void;
}

export function RenameFolderDialog({
  folder,
  actions,
  onClose,
  onFailed,
}: RenameFolderDialogProps) {
  const { t } = useTranslation();
  const failedSubmit = useRef(false);

  const renameFolder = useCallback(
    (name: string) => {
      if (actions.renameFolder(folder.id, name.trim())) return;
      failedSubmit.current = true;
      onFailed?.("rename");
    },
    [actions, folder.id, onFailed],
  );

  const close = useCallback(() => {
    // The shared rename modal calls onClose after a fulfilled submit.
    if (failedSubmit.current) {
      failedSubmit.current = false;
      return;
    }
    onClose();
  }, [onClose]);

  return (
    <AdaptiveRenameModal
      visible
      title={t("sidebar.folders.dialogs.renameTitle")}
      initialValue={folder.name}
      placeholder={t("sidebar.folders.dialogs.namePlaceholder")}
      submitLabel={t("sidebar.folders.dialogs.rename")}
      maxLength={200}
      onClose={close}
      onSubmit={renameFolder}
      testID="folder-sidebar-rename-modal"
    />
  );
}
