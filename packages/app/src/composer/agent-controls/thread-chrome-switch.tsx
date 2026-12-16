import type { AgentFeature } from "@getpaseo/protocol/agent-types";

export const THREAD_CHROME_FEATURE_ID = "chrome";

/** The thread's browser toggle, when its provider offers one on this machine. */
export function findThreadChromeFeature(
  features: AgentFeature[] | undefined,
): Extract<AgentFeature, { type: "toggle" }> | null {
  const feature = features?.find((entry) => entry.id === THREAD_CHROME_FEATURE_ID);
  return feature?.type === "toggle" ? feature : null;
}
