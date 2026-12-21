import { ChecklistProgressFlower } from "@/task-checklist/progress-flower";
import { useThreadChecklistProgress } from "../state/thread-checklist-progress";

/** A folder sidebar thread's checklist progress, drawn with the sidebar's own progress mark. */
export function ThreadChecklistMark({ serverId, agentId }: { serverId: string; agentId: string }) {
  const progress = useThreadChecklistProgress(serverId, agentId);
  if (progress === null) return null;
  return (
    <ChecklistProgressFlower
      {...progress}
      testID={`folder-thread-progress-${serverId}-${agentId}`}
    />
  );
}
