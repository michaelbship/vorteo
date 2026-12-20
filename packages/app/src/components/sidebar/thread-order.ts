import { useMemo } from "react";
import { useLayoutSetting } from "@/layout-settings/use-layout-setting";
import type { LayoutSettingWord } from "@/layout-settings/registry";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type { SidebarGroupMode } from "@/stores/sidebar-view-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import {
  useSidebarThreadOrderStore,
  type SidebarThreadOrderMode,
} from "@/stores/sidebar-thread-order-store";
import type { WorkspaceThreadRow } from "@/utils/workspace-agent-activity";

export interface ThreadOrderTimestamps {
  readonly createdAtMs: number;
  readonly recentActivityMs: number;
}

const EMPTY_TIMESTAMPS_MAP: ReadonlyMap<string, ThreadOrderTimestamps> = new Map();

/**
 * The thread order toggle belongs to the project-grouped sidebar.
 */
export function shouldShowProjectsHeaderThreadOrderToggle(groupMode: SidebarGroupMode): boolean {
  return groupMode === "project";
}

export function resolveThreadOrderToggleLabels(mode: SidebarThreadOrderMode): {
  actionKey: string;
  currentKey: string;
} {
  if (mode === "recent") {
    return {
      actionKey: "settings.appearance.layoutSettings.threadOrder.switchToNewest",
      currentKey: "settings.appearance.layoutSettings.threadOrder.recent",
    };
  }
  return {
    actionKey: "settings.appearance.layoutSettings.threadOrder.switchToRecent",
    currentKey: "settings.appearance.layoutSettings.threadOrder.newest",
  };
}

function safeTimeMs(date: Date | null | undefined): number | null {
  if (!date) return null;
  const time = date.getTime();
  return Number.isFinite(time) ? time : null;
}

export function extractThreadOrderTimestamps(
  row: WorkspaceThreadRow,
  agent:
    | Pick<
        Agent,
        "createdAt" | "updatedAt" | "lastActivityAt" | "lastUserMessageAt" | "attentionTimestamp"
      >
    | undefined,
  liveLastActivityAt?: Date | null,
): ThreadOrderTimestamps {
  const enteredMs = safeTimeMs(row.enteredAt) ?? 0;
  const createdAtMs = safeTimeMs(agent?.createdAt) ?? 0;

  let recentActivityMs = enteredMs;
  const candidates = [
    safeTimeMs(liveLastActivityAt),
    safeTimeMs(agent?.lastActivityAt),
    safeTimeMs(agent?.lastUserMessageAt),
    safeTimeMs(agent?.attentionTimestamp),
    safeTimeMs(agent?.updatedAt),
  ];
  for (const candidate of candidates) {
    if (candidate !== null && candidate > recentActivityMs) {
      recentActivityMs = candidate;
    }
  }
  return { createdAtMs, recentActivityMs };
}

function createdAtMsFor(
  row: WorkspaceThreadRow,
  timestampsByAgentId: ReadonlyMap<string, ThreadOrderTimestamps>,
): number {
  return timestampsByAgentId.get(row.agentId)?.createdAtMs ?? 0;
}

function recentActivityMsFor(
  row: WorkspaceThreadRow,
  timestampsByAgentId: ReadonlyMap<string, ThreadOrderTimestamps>,
): number {
  return timestampsByAgentId.get(row.agentId)?.recentActivityMs ?? safeTimeMs(row.enteredAt) ?? 0;
}

function compareByCreatedDesc(
  left: WorkspaceThreadRow,
  right: WorkspaceThreadRow,
  timestampsByAgentId: ReadonlyMap<string, ThreadOrderTimestamps>,
): number {
  return (
    createdAtMsFor(right, timestampsByAgentId) - createdAtMsFor(left, timestampsByAgentId) ||
    left.agentId.localeCompare(right.agentId)
  );
}

function compareByRecentDesc(
  left: WorkspaceThreadRow,
  right: WorkspaceThreadRow,
  timestampsByAgentId: ReadonlyMap<string, ThreadOrderTimestamps>,
): number {
  return (
    recentActivityMsFor(right, timestampsByAgentId) -
      recentActivityMsFor(left, timestampsByAgentId) ||
    createdAtMsFor(right, timestampsByAgentId) - createdAtMsFor(left, timestampsByAgentId) ||
    left.agentId.localeCompare(right.agentId)
  );
}

/**
 * Orders a workspace's root threads; with the stock setting the urgency order is returned as it is.
 */
export function orderWorkspaceThreadRows({
  rows,
  mode,
  timestampsByAgentId,
  layout,
}: {
  rows: readonly WorkspaceThreadRow[];
  mode: SidebarThreadOrderMode;
  layout: LayoutSettingWord<"threadOrder">;
  timestampsByAgentId: ReadonlyMap<string, ThreadOrderTimestamps>;
}): readonly WorkspaceThreadRow[] {
  if (layout === "urgency" || rows.length <= 1) return rows;
  return [...rows].sort((a, b) =>
    mode === "recent"
      ? compareByRecentDesc(a, b, timestampsByAgentId)
      : compareByCreatedDesc(a, b, timestampsByAgentId),
  );
}

function sameTimestampsMap(
  left: ReadonlyMap<string, ThreadOrderTimestamps>,
  right: ReadonlyMap<string, ThreadOrderTimestamps>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [agentId, leftTs] of left) {
    const rightTs = right.get(agentId);
    if (
      !rightTs ||
      leftTs.createdAtMs !== rightTs.createdAtMs ||
      leftTs.recentActivityMs !== rightTs.recentActivityMs
    ) {
      return false;
    }
  }
  return true;
}

export function useThreadRowsInOrder(
  serverId: string,
  rows: readonly WorkspaceThreadRow[],
): readonly WorkspaceThreadRow[] {
  const layout = useLayoutSetting("threadOrder");
  const mode = useSidebarThreadOrderStore((state) =>
    layout === "newest" ? state.mode : "created",
  );
  const timestampsByAgentId = useStoreWithEqualityFn(
    useSessionStore,
    (state) => {
      if (layout === "urgency" || rows.length <= 1) return EMPTY_TIMESTAMPS_MAP;
      const agents = state.sessions[serverId]?.agents;
      const map = new Map<string, ThreadOrderTimestamps>();
      for (const row of rows) {
        const agent = agents?.get(row.agentId);
        const liveLastActivity = state.agentLastActivity.get(row.agentId);
        map.set(row.agentId, extractThreadOrderTimestamps(row, agent, liveLastActivity));
      }
      return map;
    },
    sameTimestampsMap,
  );

  return useMemo(
    () => orderWorkspaceThreadRows({ rows, mode, timestampsByAgentId, layout }),
    [layout, mode, rows, timestampsByAgentId],
  );
}
