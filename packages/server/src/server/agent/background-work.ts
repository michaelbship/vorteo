import type { AgentBackgroundWorkItem } from "./agent-sdk-types.js";

/**
 * The list rides on every snapshot of its agent, so nothing a provider reports may make it
 * large. A backgrounded heredoc can be tens of kilobytes on its own.
 */
export const BACKGROUND_WORK_LIMITS = { title: 300, detail: 2000, summary: 1000, items: 50 };

/** Clips display text, marking what was cut the way Claude Code marks its own clipped text. */
export function clipBackgroundWorkText(value: string, limit: number): string {
  return value.length <= limit
    ? value
    : `${value.slice(0, limit)}… [+${value.length - limit} chars]`;
}

function clipOptional<T extends string | null | undefined>(value: T, limit: number): T {
  return typeof value === "string" ? (clipBackgroundWorkText(value, limit) as T) : value;
}

/** Applied to every provider's report before it is kept, whatever the provider did itself. */
export function boundBackgroundWork(
  items: readonly AgentBackgroundWorkItem[],
): AgentBackgroundWorkItem[] {
  const bounded: AgentBackgroundWorkItem[] = [];
  for (const item of items.slice(-BACKGROUND_WORK_LIMITS.items)) {
    bounded.push({
      ...item,
      title: clipOptional(item.title, BACKGROUND_WORK_LIMITS.title),
      detail: clipOptional(item.detail, BACKGROUND_WORK_LIMITS.detail),
      summary: clipOptional(item.summary, BACKGROUND_WORK_LIMITS.summary),
    });
  }
  return bounded;
}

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
