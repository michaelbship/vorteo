import { useEffect } from "react";
import { activeSubagentsExplanation } from "@/components/sidebar/explanations";
import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import { usePendingArchiveAgentIds } from "@/hooks/use-archive-agent";
import { getAgentPresentationIndex } from "./workspace-root-policy";
import { CountBadge } from "@/components/ui/count-badge";
import {
  countActiveSubagentsForParent,
  isActiveSubagent,
  selectProviderSubagentsForParent,
} from "./select";
import { refreshProviderSubagents, useProviderSubagentStore } from "./provider-store";

/** `shown` false leaves the row's sub-agent lists unrequested until it turns true; see the sidebar row. */
export function useWorkspaceSubagentCount(
  serverId: string,
  workspaceId: string,
  shown = true,
): number {
  const pending = usePendingArchiveAgentIds(serverId);
  const parents = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      if (!session) return [];
      const presentations = getAgentPresentationIndex(
        session.agents,
        session.hasHydratedWorkspaces ? session.workspaces : undefined,
      );
      return [...session.agents.values()]
        .filter(
          (agent) =>
            !agent.archivedAt &&
            !pending.has(agent.id) &&
            presentations.get(agent.id)?.workspaceId === workspaceId,
        )
        .map((agent) => agent.id)
        .sort();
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
  const providerCount = useProviderSubagentStore((state) =>
    parents.reduce(
      (sum, parentAgentId) =>
        sum +
        selectProviderSubagentsForParent(
          state,
          { serverId, parentAgentId },
          supported,
          nestingSupported,
        ).filter(isActiveSubagent).length,
      0,
    ),
  );
  useEffect(() => {
    if (!client || !supported || !shown) return;
    for (const parent of parents)
      void refreshProviderSubagents(client, serverId, parent).catch(() => undefined);
  }, [client, supported, shown, serverId, parents]);
  return managedCount + providerCount;
}

export function WorkspaceSubagentCount({
  serverId,
  workspaceId,
  shown,
}: {
  serverId: string;
  workspaceId: string;
  shown: boolean;
}) {
  const count = useWorkspaceSubagentCount(serverId, workspaceId, shown);
  return count ? (
    <CountBadge
      label={`A${count}`}
      accessibilityLabel={`${count} active subagent${count === 1 ? "" : "s"}`}
      hint={activeSubagentsExplanation(count)}
      testID={`workspace-subagent-count-${serverId}-${workspaceId}`}
    />
  ) : null;
}
