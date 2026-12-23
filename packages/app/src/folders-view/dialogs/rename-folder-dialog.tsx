import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AdaptiveRenameModal } from "@/components/rename-modal";
import type { FolderSidebarActions } from "@/folders-view/model/actions";
import type { TreeFolder } from "@/folders-view/model/tree-wire";
import { submitFolderRename } from "./folder-menu-model";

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
    (typed: string) => {
      const outcome = submitFolderRename({ folder, typed, renameFolder: actions.renameFolder });
      if (outcome === "close") return;
      failedSubmit.current = true;
      onFailed?.("rename");
    },
    [actions, folder, onFailed],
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
