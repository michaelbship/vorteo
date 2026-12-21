import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import { useOwnerAccess } from "@/execution-installation/owner-access";
import { confirmDialog } from "@/utils/confirm-dialog";

export function DeleteProfileButton({
  name,
  disabled,
  onDelete,
}: {
  name: string;
  disabled: boolean;
  onDelete: () => Promise<void>;
}) {
  const { status } = useOwnerAccess();
  const remove = useCallback(async () => {
    const confirmed = await confirmDialog({
      title: `Delete ${name || "this profile"}?`,
      message: "Chats that already use it keep running. New chats can no longer choose it.",
      confirmLabel: "Delete profile",
      destructive: true,
    });
    if (confirmed) await onDelete();
  }, [name, onDelete]);

  return (
    <Button
      variant="destructive"
      onPress={remove}
      disabled={disabled || status === "checking" || status === "locked"}
    >
      Delete profile
    </Button>
  );
}
