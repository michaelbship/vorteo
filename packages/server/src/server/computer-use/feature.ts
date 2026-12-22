import type { AgentFeature, AgentFeatureToggle } from "../agent/agent-sdk-types.js";

export const COMPUTER_USE_FEATURE_ID = "computer_use";

// Opt-in per thread and owner-only: lets the thread see and control the desktop on opted-in
// attached Nodes or this Host. Agents cannot turn this on and schedules never inherit it.
export const COMPUTER_USE_FEATURE: Omit<AgentFeatureToggle, "value"> = {
  type: "toggle",
  id: COMPUTER_USE_FEATURE_ID,
  label: "Computer Use",
  description:
    "Let this thread see and control the desktop on opted-in attached Nodes or this Host",
  tooltip: "Toggle Computer Use (owner-only)",
  icon: "monitor",
};

export function withComputerUseFeature(
  features: readonly AgentFeature[],
  enabled: boolean,
): AgentFeature[] {
  const next = features.filter((feature) => feature.id !== COMPUTER_USE_FEATURE_ID);
  next.push({ ...COMPUTER_USE_FEATURE, value: enabled });
  return next;
}
