import type { ProviderUsage } from "@getpaseo/protocol/messages";
import { normalizeClaudeManifestModelId } from "../providers/claude/model-manifest.js";

/** Classifies an Antigravity model ID into its quota bucket when unambiguous. */
export function antigravityTargetGroup(
  model: string | null | undefined,
): "gemini" | "third_party" | null {
  const trimmed = model?.trim().toLowerCase();
  if (!trimmed || /\borchestrator\b/.test(trimmed)) return null;
  if (/^gemini(?:[-_./]|$)/.test(trimmed)) return "gemini";
  if (/^(?:claude|gpt|o[134])(?:[-_./]|$)/.test(trimmed)) return "third_party";
  return null;
}

/** Display IDs may be lossy. Only the adapter's explicit family can exempt a window. */
export function usageForLaunchModel(
  reading: ProviderUsage,
  providerType: string,
  model: string | null | undefined,
): ProviderUsage {
  if (providerType === "antigravity") {
    const group = antigravityTargetGroup(model);
    if (!group) return reading;
    const windows = reading.windows.filter(
      ({ antigravityModelGroup }) => !antigravityModelGroup || antigravityModelGroup === group,
    );
    return windows.length === reading.windows.length ? reading : { ...reading, windows };
  }
  if (providerType !== "claude") return reading;
  const canonical = normalizeClaudeManifestModelId(model);
  if (!canonical) return reading;
  const family = canonical.split("-")[1];
  const windows = reading.windows.filter(
    ({ claudeModelFamily }) => !claudeModelFamily || claudeModelFamily === family,
  );
  return windows.length === reading.windows.length ? reading : { ...reading, windows };
}
