import { createContext, useContext, useMemo, useRef, type PropsWithChildren } from "react";
import { useShallow } from "zustand/react/shallow";
import { useFetchQueries } from "@/data/query";
import { pollingInterval } from "@/runtime/polling";
import {
  useHosts,
  useHostRuntimeConnectionStatuses,
  getHostRuntimeStore,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useRetainedPanelActive } from "@/components/retained-panel";
import {
  reuseEqualScheduleStates,
  scheduledWorkspaceStates,
  type WorkspaceScheduleState,
} from "./scheduled-workspaces";

const EMPTY_KEYS: ReadonlyMap<string, WorkspaceScheduleState> = new Map();
const ScheduledWorkspaces = createContext(EMPTY_KEYS);

export function ScheduledWorkspaceProvider({ children }: PropsWithChildren) {
  const hosts = useHosts();
  const active = useRetainedPanelActive();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const statuses = useHostRuntimeConnectionStatuses(serverIds);
  const agentMaps = useSessionStore(
    useShallow((state) => serverIds.map((id) => state.sessions[id]?.agents)),
  );
  // One query per host preserves its last known association while disconnected.
  // One collection feeds Standing membership and archive guards, including Git actions outside the sidebar.
  const queries = useFetchQueries(
    serverIds.map((serverId) => ({
      queryKey: ["schedules", "workspace-indicators", serverId],
      enabled: active && statuses.get(serverId) === "online",
      staleTimeMs: 5_000,
      refetchInterval: active ? pollingInterval({ activeMs: 15_000, idleMs: 60_000 }) : false,
      dataShape: "list" as const,
      queryFn: async () => {
        const client = getHostRuntimeStore().getClient(serverId);
        if (!client) throw new Error("Host disconnected");
        const payload = await client.scheduleList();
        if (payload.error) throw new Error(payload.error);
        return payload.schedules;
      },
    })),
  );
  const previousKeysRef = useRef(EMPTY_KEYS);
  // Recomputed on every render because a schedule can expire with time alone; the previous Map
  // is published again when the states are the same, so an unrelated agent update changes nothing.
  const keys = reuseEqualScheduleStates(
    previousKeysRef.current,
    scheduledWorkspaceStates(
      serverIds.map((serverId, index) => ({
        serverId,
        schedules: queries[index].data ?? [],
        agents: agentMaps[index] ?? new Map(),
      })),
      Date.now(),
    ),
  );
  previousKeysRef.current = keys;
  return <ScheduledWorkspaces.Provider value={keys}>{children}</ScheduledWorkspaces.Provider>;
}

export function useWorkspaceScheduleStates() {
  return useContext(ScheduledWorkspaces);
}

export function useWorkspaceScheduleState(serverId: string, workspaceId: string) {
  return useWorkspaceScheduleStates().get(`${serverId}:${workspaceId}`);
}
