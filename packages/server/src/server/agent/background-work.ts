import type { AgentBackgroundWorkItem } from "./agent-sdk-types.js";

/**
 * Background work lives inside the provider runtime and ends with it. Whoever releases or loses
 * that runtime records what was still running as lost, because nothing else will ever report it.
 */
export function loseRunningBackgroundWork(
  items: readonly AgentBackgroundWorkItem[],
  now: Date,
): AgentBackgroundWorkItem[] {
  return items.map((item) =>
    item.status === "running" ? { ...item, status: "lost", endedAt: now.toISOString() } : item,
  );
}
