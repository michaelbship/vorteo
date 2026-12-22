import type { TodoEntry } from "@/types/stream";
import type { Agent } from "@/stores/session-store";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";

/** Tooltip rows stay bounded; the rest are summarized as a count. */
export const MAX_REVIEW_WAIT_ROWS = 3;

/** Unfinished Review items across the workspace's live threads, in thread order. */
export function workspaceReviewTasks(
  agents: Iterable<Pick<Agent, "id" | "workspaceId" | "archivedAt" | "tasks">>,
  workspaceId: string,
  pendingArchive: ReadonlySet<string>,
): TodoEntry[] {
  const tasks: TodoEntry[] = [];
  for (const agent of agents) {
    if (agent.workspaceId !== workspaceId || agent.archivedAt || pendingArchive.has(agent.id)) {
      continue;
    }
    for (const task of agent.tasks ?? []) {
      if (task.status === "review" && !task.completed) tasks.push(task);
    }
  }
  return tasks;
}

type TaskSource = Pick<Agent, "tasks" | "questions">;

/**
 * What a thread's checklist says about it once its turn has ended. `waiting` is a confirmed wait:
 * an unfinished Review item, an open task an open owner question blocks, or another thread
 * confirmed to be waiting for this one to finish. `unfinished` is open tasks with none of those.
 */
export type TaskState = "waiting" | "unfinished" | null;

function isOpenTask(task: TodoEntry): boolean {
  return !task.completed && task.status !== "completed";
}

function isBlockedByOwner(agent: TaskSource, task: TodoEntry): boolean {
  const id = task.id;
  return (
    !!id &&
    task.source === "vorteo" &&
    isOpenTask(task) &&
    !!agent.questions?.some(
      (question) =>
        question.status === "open" &&
        question.audience !== "supervisor" &&
        question.blocks?.includes(id),
    )
  );
}

/**
 * The thread's task state. Saved wake conditions may already have fired and only the daemon knows
 * a monitor is live, so neither counts as a wait here.
 */
export function taskState(agent: TaskSource, waitsForFinish = false): TaskState {
  const waits = agent.tasks?.some(
    (task) => (task.status === "review" && !task.completed) || isBlockedByOwner(agent, task),
  );
  if (waitsForFinish || waits) return "waiting";
  return agent.tasks?.some(isOpenTask) ? "unfinished" : null;
}

/**
 * A row waiting on someone else's review should not read as ready. Only idle states give way:
 * running, needs-input and failed rows report something more urgent than the wait.
 */
export function showsReviewWait(bucket: SidebarStateBucket, reviewCount: number): boolean {
  return reviewCount > 0 && (bucket === "attention" || bucket === "done");
}

export interface ReviewWaitSummary {
  heading: string;
  rows: { key: string; title: string; detail: string | null }[];
  more: number;
}

/** "Waiting on <owner>" when every item names the same owner, otherwise a generic heading. */
export function reviewWaitSummary(tasks: readonly TodoEntry[]): ReviewWaitSummary {
  const owners = new Set(tasks.map((task) => task.owner?.trim() || ""));
  const [owner] = owners;
  const heading = owners.size === 1 && owner ? `Waiting on ${owner}` : "Waiting for review";
  const rows = tasks.slice(0, MAX_REVIEW_WAIT_ROWS).map((task) => ({
    key: task.id ?? task.text,
    title: task.text,
    detail: task.description?.trim() || null,
  }));
  return { heading, rows, more: Math.max(0, tasks.length - MAX_REVIEW_WAIT_ROWS) };
}
