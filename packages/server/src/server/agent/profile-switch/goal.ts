import type { AgentGoalState } from "@getpaseo/protocol/agent-goals";
import type { AgentGoals } from "../agent-sdk-types.js";

/** The rollout and the native goal live in separate stores. Never replace an
 * existing goal or grant a second full token budget on a different account. */
export async function restoreSwitchedGoal(
  source: AgentGoalState | undefined,
  target: AgentGoals | undefined,
  sameService: boolean,
): Promise<"paused" | "existing" | "unavailable" | undefined> {
  if (!source) return;
  if (source.status !== "ready") return "unavailable";
  const goal = source.goal;
  if (!goal) return;
  if (!sameService || !target) return "unavailable";
  try {
    const current = await target.read();
    if (current.status !== "ready") return "unavailable";
    if (current.goal) return "existing";
    if (goal.status !== "active" && goal.status !== "paused") return "unavailable";
    const remaining = goal.tokenBudget === null ? null : goal.tokenBudget - goal.tokensUsed;
    if (remaining !== null && remaining <= 0) return "unavailable";
    await target.set({ objective: goal.objective, status: "paused", tokenBudget: remaining });
    const verified = await target.read();
    return verified.status === "ready" &&
      verified.goal?.objective === goal.objective &&
      verified.goal.status === "paused" &&
      verified.goal.tokenBudget === remaining
      ? "paused"
      : "unavailable";
  } catch {
    // A provider can lack goal support even when it supports conversation carry.
    return "unavailable";
  }
}
