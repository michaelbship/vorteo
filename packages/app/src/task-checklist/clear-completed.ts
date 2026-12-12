import type { AgentTaskItem } from "@getpaseo/protocol/agent-types";
import type { ChecklistMutation } from "@getpaseo/protocol/task-checklist";

export function canClearTask(task: AgentTaskItem): boolean {
  return (
    task.source === "vorteo" && Boolean(task.id) && (task.completed || task.status === "completed")
  );
}

export async function clearCompletedTasks(
  tasks: AgentTaskItem[],
  mutate: (mutation: ChecklistMutation) => Promise<AgentTaskItem[]>,
): Promise<void> {
  const candidates = tasks.filter(canClearTask);
  const deletedIds = new Set<string>();
  let current = tasks;
  for (const candidate of candidates) {
    const id = candidate.id!;
    const task = current.find((item) => item.source === "vorteo" && item.id === id);
    if (!task || !canClearTask(task)) continue;

    // The response tells us which tasks are still completed. Only our own dependency
    // removals can change the confirmed snapshot used as the guard.
    const expectedTask = candidate.blockedBy
      ? {
          ...candidate,
          blockedBy: candidate.blockedBy.filter((dependencyId) => !deletedIds.has(dependencyId)),
        }
      : candidate;
    current = await mutate({ operation: "delete", id, expectedTask });
    deletedIds.add(id);
  }
}
