import type {
  AgentProfileSwitchTarget,
  DaemonClient,
} from "@getpaseo/client/internal/daemon-client";
import type { ProfileSwitchRequest } from "./confirm-sheet";

export type ThreadSwitchClient = Pick<DaemonClient, "switchAgentProfile">;

/**
 * Offer to stop the turn only while one is running. A permission request left
 * open without a running turn keeps the plain switch, which the daemon refuses
 * with its own message: stopping then would cancel nothing yet still pause an
 * active goal.
 */
export function offersStopTurn(agent: { status: string } | null | undefined): boolean {
  return agent?.status === "running";
}

/** A single Host request prevents queue delivery between the stop and switch. */
export async function switchThreadProfile(
  client: ThreadSwitchClient,
  agentId: string,
  readTarget: () => AgentProfileSwitchTarget,
  { stopTurn, afterTurnId, onStage }: ProfileSwitchRequest,
): Promise<void> {
  const target = readTarget();
  if (afterTurnId) {
    await client.switchAgentProfile(agentId, { ...target, afterTurnId });
    return;
  }
  if (stopTurn) onStage("switching");
  await client.switchAgentProfile(agentId, stopTurn ? { ...target, stopTurn: true } : target);
}
