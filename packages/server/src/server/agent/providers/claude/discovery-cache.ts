import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { normalizeClaudeManifestModelId, normalizeClaudeRuntimeModelId } from "./model-manifest.js";

export interface ClaudeAdvertisedModel extends ModelInfo {
  supportsThinkingOff?: boolean;
}

const ClaudeAdvertisedModelSchema = z.object({
  value: z.string(),
  resolvedModel: z.string().optional(),
  displayName: z.string(),
  description: z.string(),
  supportsEffort: z.boolean().optional(),
  supportedEffortLevels: z.array(z.enum(["low", "medium", "high", "xhigh", "max"])).optional(),
  supportsAdaptiveThinking: z.boolean().optional(),
  supportsFastMode: z.boolean().optional(),
  supportsAutoMode: z.boolean().optional(),
  supportsThinkingOff: z.boolean().optional(),
});

const ClaudeDiscoveryCacheFileSchema = z.object({
  version: z.literal(1),
  accounts: z.record(
    z.string(),
    z.object({
      updatedAt: z.string(),
      models: z.array(ClaudeAdvertisedModelSchema),
    }),
  ),
  observedContextWindows: z.record(z.string(), z.number().int().positive()),
});

type ClaudeDiscoveryCacheFile = z.infer<typeof ClaudeDiscoveryCacheFileSchema>;

const CACHE_FILENAME = "claude-model-cache.json";

const accountModels = new Map<string, { updatedAt: string; models: ClaudeAdvertisedModel[] }>();
const modelsById = new Map<string, ClaudeAdvertisedModel>();
const observedContextWindows = new Map<string, number>();
const loadedHomes = new Set<string>();
const pendingLoads = new Map<string, Promise<void>>();

export function resetClaudeDiscoveryCache(): void {
  accountModels.clear();
  modelsById.clear();
  observedContextWindows.clear();
  loadedHomes.clear();
  pendingLoads.clear();
}

function indexAdvertisedModels(models: readonly ClaudeAdvertisedModel[]): void {
  for (const model of models) {
    if (model.value === "default") continue;
    const rawId = (model.resolvedModel ?? model.value).trim();
    if (!rawId) continue;
    modelsById.set(rawId, model);
    const canonical = normalizeClaudeManifestModelId(rawId);
    if (canonical) {
      modelsById.set(canonical, model);
    }
  }
}

export function indexDiscoveredClaudeModels(models: readonly ClaudeAdvertisedModel[]): void {
  indexAdvertisedModels(models);
}

export function getDiscoveredClaudeModelInfo(
  modelId: string | null | undefined,
): ClaudeAdvertisedModel | undefined {
  const trimmed = typeof modelId === "string" ? modelId.trim() : "";
  if (!trimmed) return undefined;
  const direct = modelsById.get(trimmed);
  if (direct) return direct;
  const canonical = normalizeClaudeManifestModelId(trimmed);
  return canonical ? modelsById.get(canonical) : undefined;
}

export function getObservedClaudeContextWindow(
  modelId: string | null | undefined,
): number | undefined {
  const trimmed = typeof modelId === "string" ? modelId.trim() : "";
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase().endsWith("[1m]")) {
    return 1_000_000;
  }
  const direct = observedContextWindows.get(trimmed);
  if (direct !== undefined) return direct;
  const canonical = normalizeClaudeRuntimeModelId(trimmed);
  return canonical ? observedContextWindows.get(canonical) : undefined;
}

function cachePath(paseoHome: string): string {
  return path.join(paseoHome, CACHE_FILENAME);
}

export async function loadClaudeDiscoveryCache(paseoHome: string | undefined): Promise<void> {
  if (!paseoHome || loadedHomes.has(paseoHome)) return;
  const inflight = pendingLoads.get(paseoHome);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const raw = await fs.readFile(cachePath(paseoHome), "utf8");
      const parsed = ClaudeDiscoveryCacheFileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return;
      for (const [account, entry] of Object.entries(parsed.data.accounts)) {
        if (!accountModels.has(account)) {
          accountModels.set(account, entry);
        }
        indexAdvertisedModels(entry.models);
      }
      for (const [modelId, tokens] of Object.entries(parsed.data.observedContextWindows)) {
        if (!observedContextWindows.has(modelId)) {
          observedContextWindows.set(modelId, tokens);
        }
      }
    } catch {
      // Missing or unreadable cache starts empty and repopulates on the next probe.
    } finally {
      loadedHomes.add(paseoHome);
      pendingLoads.delete(paseoHome);
    }
  })();

  pendingLoads.set(paseoHome, task);
  return task;
}

async function persistCache(paseoHome: string): Promise<void> {
  const payload: ClaudeDiscoveryCacheFile = {
    version: 1,
    accounts: Object.fromEntries(accountModels),
    observedContextWindows: Object.fromEntries(observedContextWindows),
  };
  const filePath = cachePath(paseoHome);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.mkdir(paseoHome, { recursive: true });
    await fs.writeFile(tmpPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
    await fs.rename(tmpPath, filePath);
  } catch {
    await fs.unlink(tmpPath).catch(() => undefined);
  }
}

function cloneAdvertisedModels(models: readonly ClaudeAdvertisedModel[]): ClaudeAdvertisedModel[] {
  return structuredClone([...models]);
}

export async function recordDiscoveredClaudeModels(
  account: string,
  models: readonly ClaudeAdvertisedModel[],
  paseoHome?: string,
): Promise<void> {
  if (paseoHome) {
    await loadClaudeDiscoveryCache(paseoHome);
  }
  const cloned = cloneAdvertisedModels(models);
  accountModels.set(account, {
    updatedAt: new Date().toISOString(),
    models: cloned,
  });
  indexAdvertisedModels(cloned);
  if (paseoHome) {
    await persistCache(paseoHome);
  }
}

export async function getCachedDiscoveredClaudeModels(
  account: string,
  paseoHome?: string,
): Promise<ClaudeAdvertisedModel[] | undefined> {
  if (paseoHome) {
    await loadClaudeDiscoveryCache(paseoHome);
  }
  const cached = accountModels.get(account);
  return cached ? cloneAdvertisedModels(cached.models) : undefined;
}

export function recordObservedClaudeContextWindow(
  modelId: string | null | undefined,
  contextWindowMaxTokens: number | undefined,
  paseoHome?: string,
): void {
  if (
    typeof contextWindowMaxTokens !== "number" ||
    !Number.isFinite(contextWindowMaxTokens) ||
    contextWindowMaxTokens <= 0
  ) {
    return;
  }
  const trimmed = typeof modelId === "string" ? modelId.trim() : "";
  if (!trimmed) return;
  const canonical = normalizeClaudeRuntimeModelId(trimmed) ?? trimmed;
  const rounded = Math.round(contextWindowMaxTokens);
  if (observedContextWindows.get(canonical) === rounded) return;
  observedContextWindows.set(canonical, rounded);
  if (paseoHome) {
    void loadClaudeDiscoveryCache(paseoHome).then(() => persistCache(paseoHome));
  }
}
