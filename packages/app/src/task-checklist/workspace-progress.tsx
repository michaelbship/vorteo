import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import { usePendingArchiveAgentIds } from "@/hooks/use-archive-agent";
import { selectSystemManaged } from "@/workspace/lifecycle/system-membership";
import { workspaceChecklistProgress, type ChecklistProgress } from "./progress";
import { ChecklistProgressFlower } from "./progress-flower";

export function useWorkspaceChecklistProgress(
  serverId: string,
  workspaceId: string,
  enabled = true,
) {
  const pending = usePendingArchiveAgentIds(serverId);
  return useSessionStore(
    useShallow((state) => {
      if (!enabled) return null;
      const session = state.sessions[serverId];
      if (!session?.serverInfo?.features?.agentTaskSnapshots) return null;
      // System-managed workspaces stay out of completion progress.
      if (selectSystemManaged(state, serverId, workspaceId)) return null;
      return workspaceChecklistProgress(session.agents.values(), workspaceId, pending);
    }),
  );
}

export function WorkspaceChecklistProgress({
  serverId,
  workspaceId,
  progress,
}: {
  serverId: string;
  workspaceId: string;
  progress: ChecklistProgress;
}) {
  return (
    <ChecklistProgressFlower
      {...progress}
      testID={`workspace-task-progress-${serverId}-${workspaceId}`}
    />
  );
}
