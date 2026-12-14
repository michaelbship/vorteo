import { useMemo } from "react";
import { useShallow } from "zustand/shallow";
import { collectThreadQuestions, type ThreadQuestions } from "@/open-questions/global-model";
import { useSessionStore, type Agent } from "@/stores/session-store";

const NO_THREAD_QUESTIONS: ThreadQuestions[] = [];
const EMPTY_PENDING_ARCHIVE: ReadonlySet<string> = new Set();

/**
 * Each host's agent map, for the Factory board's agent lookup (provider, usage, start time).
 *
 * The sessions object is replaced on every chat write, so selecting it rebuilt the whole board
 * for each streamed token. A host's agent map is replaced only when one of its agents changes,
 * which is when the lookup can answer differently. Keep the selection to the maps.
 */
export function useFactoryAgentsByHost(): Readonly<Record<string, ReadonlyMap<string, Agent>>> {
  return useSessionStore(
    useShallow((store) => {
      const byHost: Record<string, ReadonlyMap<string, Agent>> = {};
      for (const host in store.sessions) byHost[host] = store.sessions[host].agents;
      return byHost;
    }),
  );
}

/**
 * Open questions from the threads of one project on one host, for the lean Factory overview.
 *
 * They depend on the host's agents (questions, titles, archive state) and workspaces (which
 * workspaces belong to the project). Selecting the whole session re-collected them on every chat
 * write; selecting the two maps recollects them only when either is replaced.
 */
export function useProjectThreadQuestions(serverId: string, projectId: string): ThreadQuestions[] {
  const agents = useSessionStore((store) => store.sessions[serverId]?.agents);
  const workspaces = useSessionStore((store) => store.sessions[serverId]?.workspaces);
  return useMemo(() => {
    if (!agents || !workspaces) return NO_THREAD_QUESTIONS;
    const workspaceIds = new Set<string>();
    for (const [workspaceId, workspace] of workspaces.entries()) {
      if (workspace.projectId === projectId) workspaceIds.add(workspaceId);
    }
    if (workspaceIds.size === 0) return NO_THREAD_QUESTIONS;
    const projectAgents = [...agents.values()].filter(
      (agent) => agent.workspaceId && workspaceIds.has(agent.workspaceId),
    );
    if (projectAgents.length === 0) return NO_THREAD_QUESTIONS;
    return collectThreadQuestions([
      {
        serverId,
        hostLabel: "",
        agents: projectAgents,
        workspaces,
        pendingArchive: EMPTY_PENDING_ARCHIVE,
      },
    ]);
  }, [agents, projectId, serverId, workspaces]);
}
