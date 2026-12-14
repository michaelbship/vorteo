import { useAgentProfiles } from "@/agent-profiles/internal/use-agent-profiles";
import { useProviderSubagentsRefresh } from "@/subagents";

/**
 * The host requests a ready chat panel has always started, without the data that came with them.
 *
 * The panel used to read this thread's sub-agent rows, checklist, finished-row archive state and
 * plugin pills and throw them away; the tracks beside the transcript read and show all four. Those
 * reads re-rendered the whole chat on every checklist or child update. The requests behind them
 * are kept here at the panel's lifetime, because a panel without tracks (a sheet with no
 * workspace) still relies on them:
 * - the profile definitions mount the daemon config and provider snapshot queries for the host,
 *   and the shared installation settings query on a managed host;
 * - the provider child list for this thread.
 * Neither changes on a checklist or child update, so keeping them costs the panel no renders.
 */
export function useAgentPanelRequests(serverId: string, agentId: string): void {
  useAgentProfiles(serverId);
  useProviderSubagentsRefresh(serverId, agentId);
}
