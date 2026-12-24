import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Logger } from "pino";

import type { AgentModelDefinition } from "../../agent-sdk-types.js";
import {
  type ClaudeAdvertisedModel,
  getDiscoveredClaudeModelInfo,
  getObservedClaudeContextWindow,
  indexDiscoveredClaudeModels,
} from "./discovery-cache.js";
import {
  buildThinkingOptions,
  CLAUDE_DEFAULT_THINKING_OPTION_ID,
  CLAUDE_LEGACY_MODEL_ALIASES,
  formatClaudeModelLabel,
  getClaudeCustomModelThinkingOptions,
  isClaudeEffortLevel,
  normalizeClaudeManifestModelId,
  normalizeClaudeRuntimeModelId as normalizeClaudeManifestRuntimeModelId,
} from "./model-manifest.js";

const CLAUDE_SETTINGS_MODEL_ENV_KEYS = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
] as const;

function legacyAliasesFor(canonicalId: string): string[] {
  const aliases: string[] = [];
  for (const [alias, target] of Object.entries(CLAUDE_LEGACY_MODEL_ALIASES)) {
    if (target === canonicalId && alias !== canonicalId) {
      aliases.push(alias);
    }
  }
  return aliases;
}

export function resolveConfiguredClaudeModel(model: AgentModelDefinition): AgentModelDefinition {
  if (model.thinkingOptions !== undefined) return model;

  const discovered = getDiscoveredClaudeModelInfo(model.id);
  if (discovered) {
    const effortLevels = (discovered.supportedEffortLevels ?? []).filter(isClaudeEffortLevel);
    if (effortLevels.length > 0) {
      const defaultThinkingOptionId = effortLevels.includes(CLAUDE_DEFAULT_THINKING_OPTION_ID)
        ? CLAUDE_DEFAULT_THINKING_OPTION_ID
        : effortLevels[0];
      const thinkingOptions = buildThinkingOptions(
        effortLevels,
        discovered.supportsThinkingOff === true,
        defaultThinkingOptionId,
      );
      return thinkingOptions ? { ...model, thinkingOptions, defaultThinkingOptionId } : model;
    }
    return model;
  }

  return { ...model, thinkingOptions: getClaudeCustomModelThinkingOptions() };
}

export function findClaudeModel(
  modelId: string | null | undefined,
): AgentModelDefinition | undefined {
  const normalizedModelId = normalizeClaudeRuntimeModelId(modelId);
  if (!normalizedModelId) {
    return undefined;
  }
  const discovered = getDiscoveredClaudeModelInfo(normalizedModelId);
  const label = discovered?.displayName.trim() || formatClaudeModelLabel(normalizedModelId);
  const description = discovered?.description.trim() || "Reported by Claude Code";
  const contextWindowMaxTokens = getClaudeContextWindowMaxTokens(normalizedModelId);
  return {
    provider: "claude",
    id: normalizedModelId,
    label,
    description,
    ...(contextWindowMaxTokens !== undefined ? { contextWindowMaxTokens } : {}),
  };
}

export function getClaudeContextWindowMaxTokens(
  modelId: string | null | undefined,
): number | undefined {
  return getObservedClaudeContextWindow(modelId);
}

function resolveDefaultDiscoveredModelId(
  advertisedModels: readonly ClaudeAdvertisedModel[],
): string | null {
  for (const advertised of advertisedModels) {
    if (advertised.value !== "default") continue;
    const rawDefault = (advertised.resolvedModel ?? "").trim();
    if (rawDefault) {
      return normalizeClaudeManifestModelId(rawDefault) ?? rawDefault;
    }
    break;
  }
  return null;
}

function toDiscoveredModelDefinition(
  advertised: ClaudeAdvertisedModel,
  id: string,
  rawId: string,
  defaultModelId: string | null,
): AgentModelDefinition {
  const aliases = new Set<string>(legacyAliasesFor(id));
  if (rawId !== id) {
    aliases.add(rawId);
  }

  const definition: AgentModelDefinition = {
    provider: "claude",
    id,
    label: advertised.displayName.trim() || formatClaudeModelLabel(id),
    description: advertised.description.trim() || "Reported by Claude Code",
  };
  if (aliases.size > 0) {
    definition.aliases = [...aliases];
  }
  if (defaultModelId && id === defaultModelId) {
    definition.isDefault = true;
  }

  const contextWindowMaxTokens = getClaudeContextWindowMaxTokens(id);
  if (contextWindowMaxTokens !== undefined) {
    definition.contextWindowMaxTokens = contextWindowMaxTokens;
  }

  const effortLevels = (advertised.supportedEffortLevels ?? []).filter(isClaudeEffortLevel);
  if (effortLevels.length > 0) {
    const defaultThinkingOptionId = effortLevels.includes(CLAUDE_DEFAULT_THINKING_OPTION_ID)
      ? CLAUDE_DEFAULT_THINKING_OPTION_ID
      : effortLevels[0];
    definition.thinkingOptions = buildThinkingOptions(
      effortLevels,
      advertised.supportsThinkingOff === true,
      defaultThinkingOptionId,
    );
    definition.defaultThinkingOptionId = defaultThinkingOptionId;
  }
  return definition;
}

/**
 * Build the Claude catalog directly from models advertised by Claude Code's `supportedModels()`,
 * using the `"default"` pointer row for `isDefault` and preserving SDK capability flags.
 */
export function getDiscoveredClaudeModels(
  advertisedModels: readonly ClaudeAdvertisedModel[],
): AgentModelDefinition[] {
  indexDiscoveredClaudeModels(advertisedModels);

  const defaultModelId = resolveDefaultDiscoveredModelId(advertisedModels);
  const definitions: AgentModelDefinition[] = [];
  const seenIds = new Set<string>();

  for (const advertised of advertisedModels) {
    if (advertised.value === "default") continue;
    const rawId = (advertised.resolvedModel ?? advertised.value).trim();
    if (!rawId) continue;

    const id = normalizeClaudeManifestModelId(rawId) ?? rawId;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const definition = toDiscoveredModelDefinition(advertised, id, rawId, defaultModelId);
    definitions.push(definition);

    // COMPAT(claudeFable5LegacyCatalogEntry): added in v0.3.0, remove after 2027-02-06 once pre-v0.3.0 apps are outside support.
    if (id === "claude-fable-5") {
      definitions.push({
        ...definition,
        id: "claude-fable-5[1m]",
        aliases: undefined,
        isDefault: undefined,
        isSelectable: false,
      });
    }
  }

  if (definitions.length > 0 && !definitions.some((model) => model.isDefault)) {
    const firstSelectable = definitions.find((model) => model.isSelectable !== false);
    if (firstSelectable) {
      firstSelectable.isDefault = true;
    }
  }

  return definitions;
}

export async function getClaudeModelsWithSettings(
  logger: Logger,
  configDir: string,
  advertisedModels: readonly ClaudeAdvertisedModel[] = [],
): Promise<AgentModelDefinition[]> {
  const discoveredModels = getDiscoveredClaudeModels(advertisedModels);
  const settingsModels = await readClaudeSettingsModels(logger, configDir);
  if (settingsModels.length === 0) {
    return discoveredModels;
  }

  const models = [...discoveredModels];

  for (const model of settingsModels) {
    const existingIndex = models.findIndex((candidate) => candidate.id === model.id);
    if (existingIndex !== -1) {
      const existing = models[existingIndex];
      if (existing?.isSelectable === false) {
        models[existingIndex] = { ...existing, ...model, isSelectable: true };
      }
      continue;
    }
    models.push(model);
  }

  return models;
}

async function readClaudeSettingsModels(
  logger: Logger,
  configDir: string,
): Promise<AgentModelDefinition[]> {
  const settingsPath = path.join(configDir, "settings.json");

  let parsed: unknown;
  try {
    const rawSettings = await fs.readFile(settingsPath, "utf8");
    parsed = JSON.parse(rawSettings);
  } catch (error) {
    logger.debug({ err: error, settingsPath }, "Failed to read Claude settings models");
    return [];
  }

  if (!isRecord(parsed)) {
    logger.debug({ settingsPath }, "Claude settings.json is not an object");
    return [];
  }

  const models: AgentModelDefinition[] = [];
  addSettingsModel(models, parsed.model, "model");

  const env = parsed.env;
  if (env === undefined) {
    return models;
  }
  if (!isRecord(env)) {
    logger.debug({ settingsPath }, "Claude settings.json env is not an object");
    return models;
  }

  for (const envKey of CLAUDE_SETTINGS_MODEL_ENV_KEYS) {
    addSettingsModel(models, env[envKey], `env.${envKey}`);
  }

  return models;
}

function addSettingsModel(
  models: AgentModelDefinition[],
  value: unknown,
  settingsKey: string,
): void {
  if (typeof value !== "string") {
    return;
  }

  const id = value.trim();
  if (id.length === 0 || models.some((model) => model.id === id)) {
    return;
  }

  models.push({
    provider: "claude",
    id,
    label: id,
    description: `From Claude settings.json ${settingsKey}`,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Normalize a runtime model string (from SDK init message) to a known model ID.
 * Handles the `[1m]` suffix that the SDK appends for 1M context sessions.
 */
export function normalizeClaudeRuntimeModelId(value: string | null | undefined): string | null {
  return normalizeClaudeManifestRuntimeModelId(value);
}

/**
 * Placeholder model values Claude Code writes on frames with no real inference behind them.
 * These are not models and must never be displayed.
 */
const CLAUDE_PLACEHOLDER_MODEL_IDS = new Set(["<synthetic>"]);

/**
 * Resolve a model id observed on a Claude assistant frame, for display.
 */
export function resolveObservedClaudeModelId(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed || CLAUDE_PLACEHOLDER_MODEL_IDS.has(trimmed)) {
    return null;
  }
  return normalizeClaudeManifestRuntimeModelId(trimmed) ?? trimmed;
}
