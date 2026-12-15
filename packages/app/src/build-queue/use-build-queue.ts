import type { HeavyJobStatus } from "@getpaseo/protocol/heavy-jobs";
import type { Query, UseQueryResult } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/shallow";
import { useFetchQueries } from "@/data/query";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { pollingInterval, type PollCadence } from "@/runtime/polling";
import { useSessionStore } from "@/stores/session-store";
import { deriveBuildQueueView, findBuildQueueThreadOwner, type BuildQueueView } from "./model";

/** How often a host is read: while its line is busy and the card is open or folded, while its
 * line is idle, and when it has no status file at all, which most installations never will.
 * Without input for a while a busy line is still read every 15 s, since someone may be waiting
 * on its build. */
const BUSY_OPEN_REFRESH: PollCadence = { activeMs: 5_000, idleMs: 15_000 };
const BUSY_FOLDED_REFRESH: PollCadence = { activeMs: 15_000, idleMs: 15_000 };
const IDLE_REFRESH: PollCadence = { activeMs: 15_000, idleMs: 60_000 };
const NO_QUEUE_REFRESH: PollCadence = { activeMs: 60_000, idleMs: 300_000 };

interface HostAnswer {
  status: HeavyJobStatus | null;
  source: string;
  error: string | null;
  /** The host's clock when it answered, and the device's when the answer arrived. */
  readAt: number | null;
  receivedAt: number;
}

interface HostRead {
  answer: HostAnswer | null;
  failed: boolean;
}

function reads(results: UseQueryResult<HostAnswer, Error>[]): HostRead[] {
  return results.map((result) => ({ answer: result.data ?? null, failed: result.isError }));
}

function refreshEvery(expanded: boolean) {
  return pollingInterval((query: Query<HostAnswer, Error, HostAnswer, readonly unknown[]>) => {
    const answer = query.state.data;
    if (answer?.source === "none") return NO_QUEUE_REFRESH;
    if (!answer?.status?.jobs.length) return IDLE_REFRESH;
    return expanded ? BUSY_OPEN_REFRESH : BUSY_FOLDED_REFRESH;
  });
}

/** A clock for the timeline's "now", ticking only while the card is shown. */
function useClock(active: boolean, intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}

/**
 * Every connected environment's heavy-job queue, for the Build queue card. Each host that
 * advertises `heavyJobStatus` is read while the card's panel is shown; a host without a status
 * file is read only once a minute. Null when nothing runs, waits or was refused anywhere, so
 * the card stays hidden.
 */
export function useBuildQueue({
  viewerServerId,
  viewerAgentId,
  active,
  expanded,
}: {
  viewerServerId: string;
  viewerAgentId: string;
  active: boolean;
  expanded: boolean;
}): BuildQueueView | null {
  const hosts = useHosts();
  const supported = useSessionStore(
    useShallow((state) =>
      hosts.map(
        (host) => state.sessions[host.serverId]?.serverInfo?.features?.heavyJobStatus === true,
      ),
    ),
  );
  const refetchInterval = useMemo(() => refreshEvery(expanded), [expanded]);
  const results = useFetchQueries(
    hosts.map((host, index) => ({
      dataShape: "value" as const,
      queryKey: ["heavy-job-status", host.serverId],
      enabled: active && supported[index] === true,
      queryFn: async (): Promise<HostAnswer> => {
        const client = getHostRuntimeStore().getClient(host.serverId);
        if (!client) throw new Error("The host is disconnected.");
        const { status, source, error, readAt } = await client.getHeavyJobStatus();
        return { status, source, error, readAt: readAt ?? null, receivedAt: Date.now() };
      },
      retry: false,
      staleTimeMs: 2_000,
      refetchInterval,
    })),
    reads,
  );
  const now = useClock(active, BUSY_OPEN_REFRESH.activeMs);
  return useMemo(() => {
    const inputs = hosts.map((host, index) => {
      const { answer, failed } = results[index] ?? { answer: null, failed: false };
      const usable = supported[index] === true && answer !== null;
      return {
        serverId: host.serverId,
        label: host.label.trim() || host.serverId,
        status: usable ? answer.status : null,
        error: usable && answer.source === "file" ? answer.error : null,
        fetchFailed: usable && failed,
        // The host's clock now: its answer time plus what has passed on this device since.
        hostNow:
          usable && answer.readAt !== null ? answer.readAt + (now - answer.receivedAt) : undefined,
        readAt: usable && answer.readAt !== null ? answer.readAt : undefined,
      };
    });
    const sessions = useSessionStore.getState().sessions;
    const serverIds = hosts.map((host) => host.serverId);
    const view = deriveBuildQueueView(inputs, {
      now,
      viewerServerId,
      viewerAgentId,
      threadOwner: (agentId) =>
        findBuildQueueThreadOwner(agentId, {
          serverIds,
          read: (serverId, id) => {
            const session = sessions[serverId];
            return session?.agents.get(id) ?? session?.agentDetails.get(id);
          },
        }),
    });
    return view.visible ? view : null;
  }, [hosts, now, results, supported, viewerServerId, viewerAgentId]);
}
