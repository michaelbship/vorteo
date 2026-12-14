import type { AgentModelDefinition } from "@getpaseo/protocol/agent-types";

export function findModelByReference(
  models: AgentModelDefinition[] | null,
  modelId: string,
): AgentModelDefinition | null {
  if (!models || models.length === 0) return null;
  const normalizedModelId = modelId.trim();
  if (!normalizedModelId) return null;
  return (
    models.find((model) => model.id === normalizedModelId) ??
    models.find((model) => model.aliases?.includes(normalizedModelId)) ??
    null
  );
}

export function filterSelectableModels(
  models: AgentModelDefinition[] | null,
): AgentModelDefinition[] | null {
  return models?.filter((model) => model.isSelectable !== false) ?? null;
}

// COMPAT(antigravityStreamJson): added in v0.16.2, remove after 2027-11-19.
const LEGACY_ANTIGRAVITY_THINKING_LEVELS = new Set(["xhigh", "high", "medium", "low", "minimal"]);

function isAntigravityProvider(provider: string | undefined): boolean {
  return provider === "antigravity" || Boolean(provider?.startsWith("antigravity-account-"));
}

// COMPAT(antigravityStreamJson): added in v0.16.2, remove after 2027-11-19.
export function impliedThinkingOptionId(
  model: AgentModelDefinition | null,
  modelId: string | null | undefined,
): string | null {
  if (!model || !modelId || !isAntigravityProvider(model.provider)) return null;
  const normalizedModelId = modelId.trim();
  if (!normalizedModelId || normalizedModelId === model.id) return null;
  if (!model.aliases?.includes(normalizedModelId)) return null;
  const prefix = `${model.id}-`;
  if (!normalizedModelId.startsWith(prefix)) return null;
  const candidate = normalizedModelId.slice(prefix.length);
  if (!LEGACY_ANTIGRAVITY_THINKING_LEVELS.has(candidate)) return null;
  return model.thinkingOptions?.some((option) => option.id === candidate) ? candidate : null;
}
