import { ClaudeModelFamilySchema, type ClaudeModelFamily } from "@getpaseo/protocol/usage-limit";
import type { ProviderUsage } from "@getpaseo/protocol/messages";
import { normalizeClaudeManifestModelId } from "../providers/claude/model-manifest.js";

/** The family of a Claude model ("opus", "fable", ...), whose usage Claude may limit on its own. */
export function claudeModelFamily(model: string | null | undefined): ClaudeModelFamily | null {
  const family = ClaudeModelFamilySchema.safeParse(
    normalizeClaudeManifestModelId(model)?.split("-")[1],
  );
  return family.success ? family.data : null;
}

interface ThreadQuotaModel {
  config?: { model?: string | null } | null;
  runtimeInfo?: { model?: string | null; provider: string };
}

/**
 * Existing Claude threads can resolve a default model after launch. Pass the provider type: a
 * connected Claude account's runtime provider is its own id, not "claude".
 */
export function quotaModelForThread(
  thread: ThreadQuotaModel,
  providerType = thread.runtimeInfo?.provider,
): string | undefined {
  if (providerType === "claude" && thread.runtimeInfo?.model) return thread.runtimeInfo.model;
  return thread.config?.model ?? undefined;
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

export function isGoogleThirdPartyWindow(providerType: string, window?: string): boolean {
  return providerType === "antigravity" && (window === "3p-5h" || window === "3p-weekly");
}

/** Keep both expiries until the destination profile and account aliases are resolved. */
export interface LaunchUsageLimits {
  account?: string;
  thirdParty?: string;
}

export function launchLimitedUntil(
  limits: LaunchUsageLimits | undefined,
  providerType: string,
  model?: string | null,
): string | null {
  if (!limits) return null;
  const { account, thirdParty } = limits;
  if (
    !thirdParty ||
    (providerType === "antigravity" && antigravityTargetGroup(model) === "gemini")
  ) {
    return account ?? null;
  }
  return account && account > thirdParty ? account : thirdParty;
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
  return usageForClaudeFamily(reading, claudeModelFamily(model));
}

/** A retry reads the originating family's usage when known, then falls back to the thread's model. */
export function usageForClaudeRetry(
  reading: ProviderUsage,
  model: string | null | undefined,
  reportedFamily: string | undefined,
): ProviderUsage {
  const family = ClaudeModelFamilySchema.safeParse(reportedFamily);
  return usageForClaudeFamily(reading, family.success ? family.data : claudeModelFamily(model));
}

/** Provider-agnostic retry scoping so generic bootstrap stays free of provider names. */
export function usageForRetry(
  reading: ProviderUsage,
  providerType: string,
  model: string | null | undefined,
  reportedFamily: string | undefined,
): ProviderUsage {
  return providerType === "claude"
    ? usageForClaudeRetry(reading, model, reportedFamily)
    : usageForLaunchModel(reading, providerType, model);
}

/** Whether a recovered live stop should record a completion marker on the quota gate. */
export function recordsRecoveryCompletion(providerType: string): boolean {
  return providerType !== "claude";
}

function usageForClaudeFamily(
  reading: ProviderUsage,
  family: ClaudeModelFamily | null,
): ProviderUsage {
  if (!family) return reading;
  const windows = reading.windows.filter(
    (window) => !window.claudeModelFamily || window.claudeModelFamily === family,
  );
  return windows.length === reading.windows.length ? reading : { ...reading, windows };
}
