import type { ProviderUsage } from "@getpaseo/protocol/messages";
import { normalizeClaudeManifestModelId } from "../providers/claude/model-manifest.js";

/** The family of a Claude model ("opus", "fable", ...), whose usage Claude may limit on its own. */
export function claudeModelFamily(model: string | null | undefined): string | null {
  return normalizeClaudeManifestModelId(model)?.split("-")[1] ?? null;
}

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
  const family = claudeModelFamily(model);
  if (!family) return reading;
  const windows = reading.windows.filter(
    (window) => !window.claudeModelFamily || window.claudeModelFamily === family,
  );
  return windows.length === reading.windows.length ? reading : { ...reading, windows };
}
