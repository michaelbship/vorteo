import type { Agent } from "@/stores/session-store";

export type CloseAgentTabPolicy = { kind: "archive-on-close" } | { kind: "layout-only" };

/**
 * Closing a thread's tab only closes the tab: the thread stays in the sidebar, unarchived.
 * Archiving lives in the sidebar thread menu, with a five-second Undo. `archive-on-close` stays
 * in the type for callers that still branch on it.
 */
export function resolveCloseAgentTabPolicy(
  _agent: Pick<Agent, "parentAgentId"> | null | undefined,
): CloseAgentTabPolicy {
  return { kind: "layout-only" };
}
