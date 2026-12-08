import { useHostFeature } from "@/runtime/host-features";
import { useSessionStore, type Agent } from "@/stores/session-store";
import {
  providerVendor,
  SINGLE_SERVICE_FAMILIES,
  switchCarry,
  type Providers,
} from "./switch-carry";

/** One plain value of the thread, so the selector returns the same thing until it changes. */
function useAgentValue<T extends string | boolean | null>(
  serverId: string | null,
  agentId: string | null,
  read: (agent: Agent) => T,
  fallback: T,
): T {
  return useSessionStore((state) => {
    const agent = agentId ? state.sessions[serverId ?? ""]?.agents.get(agentId) : undefined;
    return agent ? read(agent) : fallback;
  });
}

/**
 * Whether the switch confirmation asks if the new session may look up the thread's earlier tool
 * results, and the answer it starts at. It asks for a move to another provider family, or to
 * another model on a program that serves several companies' models (OpenCode, Copilot and
 * others), on a host that records the answer, and not once the owner turned lookups off. It
 * starts at no when the owner declined on an earlier switch of the thread. The daemon makes the
 * final judgement: a move it counts as another vendor without an answer keeps that history out.
 */
export function useHistoryLookupQuestion(
  serverId: string | null,
  thread: { kind: "agent"; agentId: string } | { kind: string },
  pendingSwitch: { provider: string; model?: string | null } | null,
  daemonConfig: { providers?: Providers } | null | undefined,
): { asks: boolean; startsOn: boolean } {
  const agentId = thread.kind === "agent" && "agentId" in thread ? thread.agentId : null;
  const supported = useHostFeature(serverId, "agentHistoryLookup");
  const sourceProvider = useAgentValue(serverId, agentId, (agent) => agent.provider, null);
  const sourceModel = useAgentValue(serverId, agentId, (agent) => agent.model ?? null, null);
  const lookupsOff = useAgentValue(
    serverId,
    agentId,
    (agent) => agent.historyLookup?.scope === "off",
    false,
  );
  const declinedBefore = useAgentValue(
    serverId,
    agentId,
    (agent) => agent.historyLookup?.declinedBefore === true,
    false,
  );
  const startsOn = !declinedBefore;
  if (!supported || !sourceProvider || !pendingSwitch || lookupsOff) {
    return { asks: false, startsOn };
  }
  const providers = daemonConfig?.providers;
  const from = providerVendor(sourceProvider, providers);
  const to = providerVendor(pendingSwitch.provider, providers);
  const otherModel =
    !SINGLE_SERVICE_FAMILIES.has(to) && (pendingSwitch.model ?? null) !== sourceModel;
  return { asks: from !== to || otherModel, startsOn };
}

/** What the switch confirmation says the thread keeps; see `switchCarry`. */
export function useSwitchCarry(
  serverId: string | null,
  thread: { kind: "agent"; agentId: string } | { kind: string },
  pendingSwitch: { provider: string } | null,
  daemonConfig: { providers?: Providers } | null | undefined,
): "session" | "record" {
  const agentId = thread.kind === "agent" && "agentId" in thread ? thread.agentId : null;
  const sourceProvider = useAgentValue(serverId, agentId, (agent) => agent.provider, null);
  return switchCarry(sourceProvider, pendingSwitch?.provider ?? null, daemonConfig?.providers);
}
