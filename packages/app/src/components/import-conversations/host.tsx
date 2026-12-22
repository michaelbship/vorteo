import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { isImportableConversationHost } from "@/components/import-conversations/host-filter";
import { ImportConversationsSheet } from "@/components/import-conversations/sheet";
import { ImportSessionSheet } from "@/components/import-session-sheet";
import { useOpenProject } from "@/hooks/use-open-project";
import { useHostChooser } from "@/hosts/host-chooser";
import { selectHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useImportConversationsStore } from "@/stores/import-conversations-store";
import { useSessionStore } from "@/stores/session-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";

/**
 * The one Bring in conversations sheet, mounted with the app shell so a run keeps
 * its result when Settings or Add project closes. Its state belongs to the host it
 * opened for: opening it for another host starts afresh.
 */
export function ImportConversationsHost() {
  const request = useImportConversationsStore((state) => state.request);
  const visible = useImportConversationsStore((state) => state.visible);
  const hide = useImportConversationsStore((state) => state.hide);
  const serverId = request?.serverId ?? "";
  const client = useHostRuntimeClient(serverId);
  const openProject = useOpenProject(serverId || null);

  const openThread = useCallback(
    async (thread: { id: string; cwd: string }) => {
      if (!serverId) return false;
      const project = await openProject(thread.cwd);
      if (!project.ok) return false;
      navigateToAgent({ serverId, agentId: thread.id });
      return true;
    },
    [openProject, serverId],
  );
  const openImported = useCallback(
    (agent: { id: string; cwd: string }) => void openThread(agent),
    [openThread],
  );

  if (!request) return null;
  if (!request.batch) {
    return (
      <ImportSessionSheet
        key={request.serverId}
        visible={visible}
        client={client}
        serverId={request.serverId}
        onClose={hide}
        onImported={openImported}
      />
    );
  }
  return (
    <ImportConversationsSheet
      key={request.serverId}
      visible={visible}
      client={client}
      serverId={request.serverId}
      onClose={hide}
      onOpenThread={openThread}
      folderClient={client}
    />
  );
}

/** Opens the sheet for a host, the four-step flow where the Host can find and import a batch. */
export function useOpenImportConversations(): {
  open: () => void;
  openForHost: (serverId: string) => void;
} {
  const { t } = useTranslation();
  const chooseHost = useHostChooser();
  const openSheet = useImportConversationsStore((state) => state.open);
  const openForHost = useCallback(
    (serverId: string) => {
      if (!isImportableConversationHost({ serverId })) return;
      openSheet({
        serverId,
        batch: selectHostFeature(useSessionStore.getState(), serverId, "conversationImport"),
      });
    },
    [openSheet],
  );
  const open = useCallback(
    () =>
      chooseHost({
        title: t("importSession.chooseHostTitle"),
        filter: (host) => isImportableConversationHost(host),
        onChooseHost: openForHost,
      }),
    [chooseHost, openForHost, t],
  );
  return { open, openForHost };
}
