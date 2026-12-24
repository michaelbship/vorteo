import { useStoreWithEqualityFn } from "zustand/traditional";
import { useSessionStore, type Agent } from "@/stores/session-store";
import {
  collectAllPanes,
  collectAllTabs,
  findPaneById,
  selectExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
  type SplitPane,
} from "@/stores/workspace-layout-store";
import { isWorkspaceRootAgent } from "@/subagents/policies";
import {
  buildWorkspaceTabPersistenceKey,
  type WorkspaceTab,
  type WorkspaceTabTarget,
} from "@/workspace-tabs/model";

const EMPTY_ANCESTOR_IDS: ReadonlySet<string> = new Set();
const MAX_ANCESTOR_DEPTH = 8;

function agentIdFromTabTarget(target: WorkspaceTabTarget | null | undefined): string | null {
  if (!target) return null;
  if (target.kind === "agent") return target.agentId;
  if (target.kind === "provider_subagent") return target.parentAgentId;
  return null;
}

function focusedTabAgentIdFromPane(
  pane: SplitPane | null | undefined,
  tabs: readonly WorkspaceTab[],
): string | null {
  if (!pane || pane.hidden || pane.tabIds.length === 0) return null;
  const targetTabId = pane.focusedTabId ?? pane.tabIds[0] ?? null;
  if (!targetTabId) return null;
  const focusedTab = tabs.find((tab) => tab.tabId === targetTabId) ?? null;
  return agentIdFromTabTarget(focusedTab?.target);
}

/**
 * Resolves the active thread (agent ID) currently shown in the selected workspace.
 * Falls back from the Explorer sidebar pane to the primary visible pane so inspecting
 * Files or Changes never drops the active thread highlight in the left sidebar.
 */
export function useActiveWorkspaceThreadId(
  serverId: string,
  workspaceId: string,
  workspaceSelected: boolean,
): string | null {
  const workspaceKey = workspaceSelected
    ? buildWorkspaceTabPersistenceKey({ serverId, workspaceId })
    : null;

  return useWorkspaceLayoutStore((state) => {
    if (!workspaceKey) return null;

    const pendingAgentId = agentIdFromTabTarget(state.pendingOpenByWorkspace[workspaceKey]?.target);
    if (pendingAgentId) return pendingAgentId;

    const sheets = state.sheetsByWorkspace[workspaceKey];
    const topSheet = sheets && sheets.length > 0 ? sheets[sheets.length - 1] : null;
    const sheetAgentId = agentIdFromTabTarget(topSheet?.tab.target);
    if (sheetAgentId) return sheetAgentId;

    const layout = state.layoutByWorkspace[workspaceKey];
    if (!layout) return null;

    const tabs = collectAllTabs(layout.root);
    const explorerPaneId = selectExplorerSidebarPaneId(state, workspaceKey);
    const focusedPane = findPaneById(layout.root, layout.focusedPaneId);
    if (focusedPane && !focusedPane.hidden && focusedPane.id !== explorerPaneId) {
      return focusedTabAgentIdFromPane(focusedPane, tabs);
    }

    const fallbackPane = collectAllPanes(layout.root).find(
      (pane) => !pane.hidden && pane.id !== explorerPaneId && pane.tabIds.length > 0,
    );
    return focusedTabAgentIdFromPane(fallbackPane, tabs);
  });
}

function collectSameWorkspaceAncestorIds(
  agents: ReadonlyMap<string, Agent> | undefined,
  activeAgentId: string | null,
): ReadonlySet<string> {
  if (!agents || !activeAgentId) return EMPTY_ANCESTOR_IDS;
  const start = agents.get(activeAgentId);
  if (!start || start.archivedAt) return EMPTY_ANCESTOR_IDS;

  const ancestors = new Set<string>();
  const visited = new Set<string>([activeAgentId]);
  let current: Agent = start;
  let depth = 0;

  while (current.parentAgentId && depth < MAX_ANCESTOR_DEPTH) {
    const parentId = current.parentAgentId;
    if (visited.has(parentId)) break;
    visited.add(parentId);

    const parent = agents.get(parentId);
    if (!parent || parent.archivedAt || isWorkspaceRootAgent(current, parent)) break;

    ancestors.add(parentId);
    current = parent;
    depth += 1;
  }

  return ancestors.size > 0 ? ancestors : EMPTY_ANCESTOR_IDS;
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

/**
 * Returns the same-workspace ancestor agent IDs above the currently active thread (excluding
 * the active thread itself), so the sidebar can light the thread line that owns the helper on
 * screen and keep its outline open.
 */
export function useActiveThreadAncestorIds(
  serverId: string,
  activeAgentId: string | null,
): ReadonlySet<string> {
  return useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      if (!activeAgentId) return EMPTY_ANCESTOR_IDS;
      return collectSameWorkspaceAncestorIds(state.sessions[serverId]?.agents, activeAgentId);
    },
    sameStringSet,
  );
}
