import type { AgentSelectOption } from "../../agent-sdk-types.js";
import { getDiscoveredClaudeModelInfo } from "./discovery-cache.js";

export type ClaudeEffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

const CLAUDE_EFFORT_LEVELS = {
  standard: ["low", "medium", "high", "max"],
  xhigh: ["low", "medium", "high", "xhigh", "max"],
} as const satisfies Record<string, readonly ClaudeEffortLevel[]>;

const CLAUDE_EFFORT_LABELS = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
} as const satisfies Record<ClaudeEffortLevel, string>;

export const CLAUDE_DEFAULT_THINKING_OPTION_ID: ClaudeEffortLevel = "high";
export const CLAUDE_DISABLED_THINKING_OPTION_ID = "off";
export const CLAUDE_ULTRACODE_THINKING_OPTION_ID = "ultracode";

// COMPAT(claudeFable5OneMillionId): added in v0.3.0, remove after 2027-02-06 once pre-v0.3.0 app preferences are outside support.
export const CLAUDE_LEGACY_MODEL_ALIASES: Readonly<Record<string, string>> = {
  "claude-fable-5[1m]": "claude-fable-5",
  "claude-opus-5[1m]": "claude-opus-5",
  "claude-opus-5-5[1m]": "claude-opus-5-5",
  "claude-sonnet-5-5[1m]": "claude-sonnet-5-5",
  "claude-fable-5-1[1m]": "claude-fable-5-1",
  "claude-fable-5-2[1m]": "claude-fable-5-2",
};

export interface ParsedClaudeModelId {
  family: string;
  major: number;
  minor?: number;
  hasOneMillionContext: boolean;
  canonicalId: string;
}

export function isClaudeEffortLevel(value: string): value is ClaudeEffortLevel {
  return Object.hasOwn(CLAUDE_EFFORT_LABELS, value);
}

export function buildThinkingOptions(
  effortLevels: readonly ClaudeEffortLevel[] | undefined,
  supportsThinkingDisabled: boolean,
  defaultThinkingOptionId: ClaudeEffortLevel,
): AgentSelectOption[] | undefined {
  if (!effortLevels || effortLevels.length === 0) {
    return undefined;
  }

  const options: AgentSelectOption[] = [
    ...(supportsThinkingDisabled ? [{ id: CLAUDE_DISABLED_THINKING_OPTION_ID, label: "Off" }] : []),
    ...effortLevels.map((id) => ({
      id,
      label: CLAUDE_EFFORT_LABELS[id],
      ...(id === defaultThinkingOptionId ? { isDefault: true } : {}),
    })),
  ];

  if (effortLevels.includes("xhigh")) {
    options.push({ id: CLAUDE_ULTRACODE_THINKING_OPTION_ID, label: "Ultra Code" });
  }

  return options;
}

export function claudeCodeVersionAtLeast(version: string, minimumVersion: string): boolean {
  return compareVersions(version, minimumVersion) >= 0;
}

export function compareVersions(left: string, right: string): number {
  const leftParts = parseClaudeCodeVersion(left);
  const rightParts = parseClaudeCodeVersion(right);
  if (!leftParts || !rightParts) {
    return -1;
  }
  for (let index = 0; index < leftParts.length; index += 1) {
    const difference = leftParts[index] - rightParts[index];
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

export function parseClaudeCodeVersion(value: string): [number, number, number] | null {
  const match =
    value.match(/\b(\d+)\.(\d+)\.(\d+)\s+\(Claude Code\)/i) ??
    value.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function buildParsedClaudeModelId(
  familyValue: string,
  majorText: string,
  minorText: string | undefined,
  hasOneMillionContext: boolean,
): ParsedClaudeModelId {
  const family = familyValue.toLowerCase();
  const major = Number(majorText);
  const minor = minorText !== undefined ? Number(minorText) : undefined;
  const suffix = hasOneMillionContext ? "[1m]" : "";
  const rawCanonical =
    minor !== undefined
      ? `claude-${family}-${major}-${minor}${suffix}`
      : `claude-${family}-${major}${suffix}`;
  const canonicalId = CLAUDE_LEGACY_MODEL_ALIASES[rawCanonical] ?? rawCanonical;
  return {
    family,
    major,
    ...(minor !== undefined ? { minor } : {}),
    hasOneMillionContext: canonicalId.endsWith("[1m]"),
    canonicalId,
  };
}

/**
 * Parse a first-party Claude model ID structurally without consulting a static catalog.
 * Accepts both full `claude-<family>-<ver>` IDs (including future family names) and
 * known family shorthands like `opus-5-6`, while rejecting bare aliases (`opus`, `default`)
 * and provider-prefixed gateway/cloud IDs.
 */
export function parseClaudeModelId(value: string | null | undefined): ParsedClaudeModelId | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    return null;
  }

  const hasOneMillionContext = trimmed.toLowerCase().includes("[1m]");

  const majorMinorDirect = trimmed.match(
    /^claude[-_ ]([a-z]+)[-_ ]+(\d{1,2})[-.](\d{1,2})(?:\[1m\])?(?:[-_ ]+\d{8})?(?:\[1m\])?$/i,
  );
  if (majorMinorDirect) {
    return buildParsedClaudeModelId(
      majorMinorDirect[1],
      majorMinorDirect[2],
      majorMinorDirect[3],
      hasOneMillionContext,
    );
  }

  const majorOnlyDirect = trimmed.match(
    /^claude[-_ ]([a-z]+)[-_ ]+(\d{1,2})(?:\[1m\])?(?:[-_ ]+\d{8})?(?:\[1m\])?$/i,
  );
  if (majorOnlyDirect) {
    return buildParsedClaudeModelId(
      majorOnlyDirect[1],
      majorOnlyDirect[2],
      undefined,
      hasOneMillionContext,
    );
  }

  const majorMinorShorthand = trimmed.match(
    /^(mythos|fable|opus|sonnet|haiku)[-_ ]+(\d{1,2})[-.](\d{1,2})(?:\[1m\])?(?:[-_ ]+\d{8})?(?:\[1m\])?$/i,
  );
  if (majorMinorShorthand) {
    return buildParsedClaudeModelId(
      majorMinorShorthand[1],
      majorMinorShorthand[2],
      majorMinorShorthand[3],
      hasOneMillionContext,
    );
  }

  const majorOnlyShorthand = trimmed.match(
    /^(mythos|fable|opus|sonnet|haiku)[-_ ]+(\d{1,2})(?:\[1m\])?(?:[-_ ]+\d{8})?(?:\[1m\])?$/i,
  );
  if (majorOnlyShorthand) {
    return buildParsedClaudeModelId(
      majorOnlyShorthand[1],
      majorOnlyShorthand[2],
      undefined,
      hasOneMillionContext,
    );
  }

  return null;
}

/**
 * Normalize first-party Claude model IDs structurally. Provider-prefixed runtime IDs
 * (such as Bedrock or OpenRouter paths) intentionally return null here and use
 * normalizeClaudeRuntimeModelId instead.
 */
export function normalizeClaudeManifestModelId(value: string | null | undefined): string | null {
  return parseClaudeModelId(value)?.canonicalId ?? null;
}

/**
 * Normalize a Claude Code runtime/config model string to a canonical Claude model ID.
 * Runtime metadata may include provider prefixes such as Bedrock model IDs; feature
 * gates should use normalizeClaudeManifestModelId instead.
 */
export function normalizeClaudeRuntimeModelId(value: string | null | undefined): string | null {
  const direct = normalizeClaudeManifestModelId(value);
  if (direct) {
    return direct;
  }

  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    return null;
  }

  const hasOneMillionContext = trimmed.toLowerCase().includes("[1m]");

  const majorMinorMatch = trimmed.match(
    /claude[-_ ]([a-z]+)[-_ ]+(\d{1,2})[-.](\d{1,2})(?!\d)(?:\[1m\])?/i,
  );
  if (majorMinorMatch) {
    return buildParsedClaudeModelId(
      majorMinorMatch[1],
      majorMinorMatch[2],
      majorMinorMatch[3],
      hasOneMillionContext,
    ).canonicalId;
  }

  // The lookahead keeps an unparsed minor release from collapsing onto its major version while
  // still accepting an 8-digit date suffix such as "claude-opus-5-20260301".
  const majorOnlyMatch = trimmed.match(
    /claude[-_ ]([a-z]+)[-_ ]+(\d{1,2})(?![-.]\d{1,2}(?!\d))(?:\[1m\])?/i,
  );
  if (!majorOnlyMatch) {
    return null;
  }

  return buildParsedClaudeModelId(
    majorOnlyMatch[1],
    majorOnlyMatch[2],
    undefined,
    hasOneMillionContext,
  ).canonicalId;
}

export function formatClaudeModelLabel(modelId: string): string {
  const parsed = parseClaudeModelId(modelId);
  if (!parsed) return modelId;
  const family = parsed.family.charAt(0).toUpperCase() + parsed.family.slice(1);
  const version =
    parsed.minor !== undefined ? `${parsed.major}.${parsed.minor}` : `${parsed.major}`;
  return parsed.hasOneMillionContext ? `${family} ${version} 1M` : `${family} ${version}`;
}

export interface ClaudeDisabledThinkingResolution {
  supported: boolean;
  fallbackThinkingOptionId: string | undefined;
}

function defaultEffortFromDiscovered(
  effortLevels: readonly string[] | undefined,
): ClaudeEffortLevel | undefined {
  const valid = (effortLevels ?? []).filter(isClaudeEffortLevel);
  if (valid.length === 0) return undefined;
  return valid.includes(CLAUDE_DEFAULT_THINKING_OPTION_ID)
    ? CLAUDE_DEFAULT_THINKING_OPTION_ID
    : valid[0];
}

/**
 * Resolve disabled-thinking capability from live Claude Code discovery first, falling back to
 * structural heuristics only before the first catalog probe completes.
 */
export function resolveClaudeDisabledThinkingForModel(
  modelId: string | null | undefined,
): ClaudeDisabledThinkingResolution {
  const parsed = parseClaudeModelId(modelId);
  if (!parsed) {
    return { supported: false, fallbackThinkingOptionId: undefined };
  }

  const discovered = getDiscoveredClaudeModelInfo(parsed.canonicalId);
  if (discovered) {
    const hasEffort =
      discovered.supportsEffort !== false && !(parsed.family === "haiku" && parsed.major < 5);
    const fallback =
      defaultEffortFromDiscovered(discovered.supportedEffortLevels) ??
      (hasEffort ? CLAUDE_DEFAULT_THINKING_OPTION_ID : undefined);
    if (typeof discovered.supportsThinkingOff === "boolean") {
      return {
        supported: discovered.supportsThinkingOff,
        fallbackThinkingOptionId: fallback,
      };
    }
    return {
      supported: false,
      fallbackThinkingOptionId: fallback,
    };
  }

  // Pre-discovery fallback for sessions constructed before the first catalog probe.
  const preAdaptiveFamily = parsed.family !== "fable" && parsed.family !== "mythos";
  const supportsOff =
    preAdaptiveFamily && (parsed.major < 5 || (parsed.major === 5 && parsed.minor === undefined));
  const hasEffort = !(parsed.family === "haiku" && parsed.major < 5);
  return {
    supported: supportsOff,
    fallbackThinkingOptionId: hasEffort ? CLAUDE_DEFAULT_THINKING_OPTION_ID : undefined,
  };
}

/**
 * Resolve fast-mode support from live Claude Code discovery first, falling back to first-party
 * Opus models only before the first catalog probe completes. Provider-prefixed IDs stay false.
 */
export function claudeManifestModelSupportsFastMode(modelId: string | null | undefined): boolean {
  const parsed = parseClaudeModelId(modelId);
  if (!parsed) {
    return false;
  }

  const discovered = getDiscoveredClaudeModelInfo(parsed.canonicalId);
  if (discovered && typeof discovered.supportsFastMode === "boolean") {
    return discovered.supportsFastMode;
  }

  return parsed.family === "opus";
}

export function getClaudeCustomModelThinkingOptions(): AgentSelectOption[] {
  return CLAUDE_EFFORT_LEVELS.standard.map((id) => {
    const option: AgentSelectOption = { id, label: CLAUDE_EFFORT_LABELS[id] };
    if (id === CLAUDE_DEFAULT_THINKING_OPTION_ID) option.isDefault = true;
    return option;
  });
}
