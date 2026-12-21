import { useShallow } from "zustand/shallow";
import { SIDEBAR_OPTIONAL_MARKS_WIDTH, useSidebarWidth } from "@/components/sidebar/sidebar-width";
import { useSidebarRowItems } from "@/components/sidebar/display-preferences/model";
import { usePendingArchiveAgentIds } from "@/hooks/use-archive-agent";
import { useSessionStore } from "@/stores/session-store";
import { workspaceChecklistProgress, type ChecklistProgress } from "@/task-checklist/progress";
import { selectSystemManaged } from "@/workspace/lifecycle/system-membership";

type SessionsState = ReturnType<typeof useSessionStore.getState>;

/**
 * One thread's checklist progress, by the sidebar's own sum over just this thread, so its archive
 * rules hold. Null where today's row shows no mark: the Host sends no task snapshots, the
 * thread's workspace is system-managed, or the thread has no checklist.
 */
export function selectThreadChecklistProgress(
  state: SessionsState,
  serverId: string,
  agentId: string,
  pendingArchive: ReadonlySet<string>,
): ChecklistProgress | null {
  const session = state.sessions[serverId];
  if (!session?.serverInfo?.features?.agentTaskSnapshots) return null;
  const agent = session.agents.get(agentId);
  const workspaceId = agent?.workspaceId;
  if (!agent || !workspaceId) return null;
  if (selectSystemManaged(state, serverId, workspaceId)) return null;
  const progress = workspaceChecklistProgress([agent], workspaceId, pendingArchive);
  return progress.total > 0 ? progress : null;
}

/**
 * The folder sidebar thread line's checklist progress, shown where today's workspace row shows
 * its own: with the sidebar's activity marks on and the sidebar wide enough for them.
 */
export function useThreadChecklistProgress(
  serverId: string,
  agentId: string,
): ChecklistProgress | null {
  const pending = usePendingArchiveAgentIds(serverId);
  const { activityBadges } = useSidebarRowItems();
  const width = useSidebarWidth();
  const shown = activityBadges && width >= SIDEBAR_OPTIONAL_MARKS_WIDTH;
  return useSessionStore(
    useShallow((state) =>
      shown ? selectThreadChecklistProgress(state, serverId, agentId, pending) : null,
    ),
  );
}
