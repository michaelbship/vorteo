import { useEffect } from "react";
import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import { usePendingArchiveAgentIds } from "@/hooks/use-archive-agent";
import { presentedWorkspaceAgentIds } from "@/utils/workspace-agent-membership";
import { CountBadge } from "@/components/ui/count-badge";
import { countActiveProviderSubagentsForParent, countActiveSubagentsForParent } from "./select";
import { refreshProviderSubagents, useProviderSubagentStore } from "./provider-store";

const NO_PARENTS: readonly string[] = [];

export function useWorkspaceSubagentCount(serverId: string, workspaceId: string): number {
  const pending = usePendingArchiveAgentIds(serverId);
  const parents = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      if (!session) return NO_PARENTS;
      // Shared with every other row on this host; see workspace-agent-membership.
      const shown = presentedWorkspaceAgentIds(
        session.agents,
        session.hasHydratedWorkspaces ? session.workspaces : undefined,
        workspaceId,
      );
      // A thread leaves the count while its archive is pending and returns if that is undone.
      return pending.size === 0 ? shown : shown.filter((agentId) => !pending.has(agentId));
    }),
  );
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerSubagents === true,
  );
  const nestingSupported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerSubagentNesting === true,
  );
  const client = useSessionStore((state) => state.sessions[serverId]?.client);
  // The sidebar counts work in progress; finished children remain available in their cards.
  const managedCount = useSessionStore((state) => {
    let count = 0;
    for (const parentAgentId of parents)
      count += countActiveSubagentsForParent(state, { serverId, parentAgentId }, pending);
    return count;
  });
  // Subscribes to a number: a child's timeline event rewrites the provider store without
  // changing any count, and must not rebuild rows or wake this workspace row.
  const providerCount = useProviderSubagentStore((state) => {
    let count = 0;
    for (const parentAgentId of parents)
      count += countActiveProviderSubagentsForParent(
        state,
        { serverId, parentAgentId },
        supported,
        nestingSupported,
      );
    return count;
  });
  useEffect(() => {
    if (!client || !supported) return;
    for (const parent of parents)
      void refreshProviderSubagents(client, serverId, parent).catch(() => undefined);
  }, [client, supported, serverId, parents]);
  return managedCount + providerCount;
}

export function WorkspaceSubagentCount({
  serverId,
  workspaceId,
}: {
  serverId: string;
  workspaceId: string;
}) {
  const count = useWorkspaceSubagentCount(serverId, workspaceId);
  return count ? (
    <CountBadge
      label={`A${count}`}
      accessibilityLabel={`${count} active subagent${count === 1 ? "" : "s"}`}
      testID={`workspace-subagent-count-${serverId}-${workspaceId}`}
    />
  ) : null;
}
