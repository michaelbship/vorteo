import { getPanelInstanceAttributes } from "@/panels/panel-instance-attributes";
import { useDraftStore } from "@/stores/draft-store";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useSessionStore } from "@/stores/session-store";
import { hasFinishedTurn } from "@/subagents/archive-finished";
import { closeTabInLayout, collectAllTabs } from "@/stores/workspace-layout-actions";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { providerSubagentKey, useProviderSubagentStore } from "@/subagents/provider-store";
import equal from "fast-deep-equal";

interface WorkspaceReference {
  workspaceKey: string;
  workspaceId: string;
  serverId: string;
}

function canClose(workspace: WorkspaceReference, { target, tabId }: WorkspaceTab): boolean {
  if (getPanelInstanceAttributes({ ...(target.environment ?? workspace), tabId }).modified)
    return false;
  if (target.kind === "draft" || target.kind === "new_tab") return false;
  const serverId = target.environment?.serverId ?? workspace.serverId;
  if (target.kind === "provider_subagent") {
    const key = providerSubagentKey(serverId, target.parentAgentId, target.subagentId);
    const status = useProviderSubagentStore.getState().descriptors.get(key)?.status;
    return status === "completed" || status === "failed" || status === "canceled";
  }
  if (target.kind !== "agent") return true;
  return canCloseAgentTab(serverId, target.agentId);
}

export function mustPreserveAgentDraft(serverId: string, agentId: string): boolean {
  if (!useDraftStore.persist.hasHydrated()) return true;
  const state = useDraftStore.getState();
  const key = buildDraftStoreKey({ serverId, agentId });
  if (state.drafts[key]?.lifecycle !== "active") return false;
  const input = state.getDraftInput(key);
  return !input || Boolean(input.text || input.attachments.length);
}

function canCloseAgentTab(serverId: string, agentId: string): boolean {
  const session = useSessionStore.getState().sessions[serverId];
  const agent = session?.agents.get(agentId);
  return Boolean(
    session?.hasHydratedAgents &&
    session.client?.isConnected &&
    agent &&
    hasFinishedTurn(agent) &&
    agent.attentionReason !== "permission" &&
    !agent.pendingPermissions.length &&
    !mustPreserveAgentDraft(serverId, agentId),
  );
}

export function inactiveTabs(workspace: WorkspaceReference) {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspace.workspaceKey];
  return layout ? collectAllTabs(layout.root).filter((tab) => canClose(workspace, tab)) : [];
}

export function closeInactiveTabs(workspace: WorkspaceReference, candidates: WorkspaceTab[]) {
  const { workspaceKey } = workspace;
  const state = useWorkspaceLayoutStore.getState();
  const before = state.layoutByWorkspace[workspaceKey];
  if (!before) return;
  const requested = new Map(candidates.map((tab) => [tab.tabId, tab.createdAt]));
  let after = before;
  for (const tab of inactiveTabs(workspace)) {
    if (requested.get(tab.tabId) !== tab.createdAt) continue;
    after =
      closeTabInLayout({
        layout: after,
        tabId: tab.tabId,
        explorerSidebarPaneId: state.explorerSidebarPaneIdByWorkspace[workspaceKey] ?? null,
      }) ?? after;
  }
  if (after === before) return;
  useWorkspaceLayoutStore.setState({
    layoutByWorkspace: { ...state.layoutByWorkspace, [workspaceKey]: after },
  });
  return () => {
    const current = useWorkspaceLayoutStore.getState().layoutByWorkspace;
    if (!equal(current[workspaceKey], after)) return false;
    useWorkspaceLayoutStore.setState({ layoutByWorkspace: { ...current, [workspaceKey]: before } });
    return true;
  };
}
