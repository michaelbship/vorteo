import type { AgentProfile } from "@getpaseo/protocol/agent-profile";

interface ManualSwitchProfileInput {
  provider: string;
  entry?: { label?: string; models?: readonly { id: string }[] | null };
  sameFamily: boolean;
  model?: string;
  thinkingOptionId?: string;
}

export function manualSwitchProfile({
  provider,
  entry,
  sameFamily,
  model,
  thinkingOptionId,
}: ManualSwitchProfileInput): AgentProfile {
  const canKeepModel =
    sameFamily || Boolean(model && entry?.models?.some((item) => item.id === model));
  return {
    id: "",
    provider,
    name: entry?.label ?? provider,
    ...(canKeepModel && model ? { model } : {}),
    ...(canKeepModel && thinkingOptionId ? { thinkingOptionId } : {}),
  };
}
