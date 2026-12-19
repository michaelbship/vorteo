import { useMutation } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { heldRefusalRows } from "@/components/import-conversations/folder-model";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useReportActionError } from "@/hooks/use-action-error";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";

/**
 * Shown above the composer of a thread brought in from a folder outside Vorteo while it is held:
 * it asks before every action, takes permission answers only from the owner, and only the owner
 * lifts the hold, after one confirmation.
 */
export function ImportHeldNotice({ serverId, agentId }: { serverId: string; agentId: string }) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "importSession.folder.hold" });
  const { supported, supportsRefusals, hold, archived } = useSessionStore(
    useShallow((state) => {
      const session = state.sessions?.[serverId];
      const agent = session?.agentDetails?.get?.(agentId) ?? session?.agents?.get?.(agentId);
      return {
        supported: session?.serverInfo?.features?.agentImportHold === true,
        supportsRefusals: session?.serverInfo?.features?.heldRefusalNotice === true,
        hold: agent?.importHold,
        archived: agent?.archivedAt != null,
      };
    }),
  );
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const reportError = useReportActionError();
  const mutation = useMutation({
    mutationFn: async () => {
      if (!client || !connected) throw new Error(t("reconnect"));
      const result = await client.liftImportHold(agentId);
      if (!result.lifted) throw new Error(result.error ?? t("liftFailed"));
    },
    onError: reportError,
    retry: false,
  });
  const { mutate } = mutation;
  const lift = useCallback(async () => {
    const confirmed = await confirmDialog({
      title: t("liftTitle"),
      message: t("liftWarning"),
      confirmLabel: t("lift"),
    });
    if (confirmed) mutate();
  }, [mutate, t]);
  if (!supported || archived || !hold || hold.liftedAt) return null;
  const day = new Date(hold.since).toLocaleDateString(i18n.resolvedLanguage);
  const imported = hold.source
    ? t("importedFrom", { source: hold.source, day })
    : t("imported", { day });
  const refusals = heldRefusalRows({ supported: supportsRefusals, hold });
  const lines = refusals.map(({ kind, from, count }) => t(`refused.${kind}`, { from, count }));
  const description = [`${imported} ${t("notice")}`, ...lines].join("\n");
  return (
    <Alert variant="warning" size="sm" description={description} testID="import-held-notice">
      <Button
        variant="outline"
        size="sm"
        disabled={!connected || mutation.isPending}
        loading={mutation.isPending}
        onPress={lift}
        testID="import-held-lift"
      >
        {t("lift")}
      </Button>
    </Alert>
  );
}
