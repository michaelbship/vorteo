import { AddProjectFlow } from "@/components/add-project-flow";
import { useOpenImportConversations } from "@/components/import-conversations/host";
import { useAddProjectFlowStore } from "@/stores/add-project-flow-store";

export function AddProjectFlowHost() {
  const request = useAddProjectFlowStore((state) => state.request);
  const close = useAddProjectFlowStore((state) => state.close);
  const importConversations = useOpenImportConversations();

  if (!request) return null;

  return (
    <AddProjectFlow
      key={request.id}
      request={request}
      onClose={close}
      onImportConversations={importConversations.openForHost}
    />
  );
}
