import {
  withProfileModels,
  type AgentProfile,
  type ProfileLibrary,
  type ProfileModelEntry,
  type ProfileNodeAccess,
} from "@getpaseo/protocol/agent-profile";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { sharedProfileId } from "@getpaseo/protocol/provider-preferences";
import { isPayPerUseProvider } from "@/create-agent-preferences/preferences";
import { findProfile } from "./library-edits";

export type SnapshotModel = NonNullable<ProviderSnapshotEntry["models"]>[number];
export type SnapshotMode = NonNullable<ProviderSnapshotEntry["modes"]>[number];
const PROVIDER_DISPLAY_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  copilot: "Copilot",
  cursor: "Cursor",
  pi: "Pi",
  omp: "Oh My Pi",
};

export interface UnifiedProviderCatalog {
  /** Stored on ProfileModelEntry.provider: provider type for accounts, or account ID for gateways. */
  readonly provider: string;
  readonly label: string;
  readonly isGateway: boolean;
  readonly models: readonly SnapshotModel[];
  readonly modes: readonly SnapshotMode[];
}

export interface UnifiedNewProfileDraft {
  readonly name: string;
  readonly notes?: string;
  readonly instructions?: string;
  readonly nodeAccess?: ProfileNodeAccess;
  readonly models: readonly ProfileModelEntry[];
}

function isCatalogReady(entry: ProviderSnapshotEntry): boolean {
  return entry.enabled !== false && entry.status !== "unavailable";
}

function displayLabelForProvider(
  provider: string,
  entry: ProviderSnapshotEntry,
  isGateway: boolean,
): string {
  if (isGateway) return entry.label?.trim() || provider;
  return PROVIDER_DISPLAY_LABELS[provider] ?? entry.label?.trim() ?? provider;
}

/**
 * Resolves the live catalog entry for a profile model's provider reference.
 * On multi-account setups, base "claude"/"codex" can be disabled while "claude-account-*" is ready,
 * and pay-per-use gateways extend "claude" — skip both disabled entries and gateways when matching a
 * subscription provider type.
 */
export function resolveCatalogEntryForProvider(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  provider: string,
  typeOf: (provider: string) => string,
): ProviderSnapshotEntry | undefined {
  if (!entries || entries.length === 0) return undefined;
  const exactReady = entries.find((entry) => entry.provider === provider && isCatalogReady(entry));
  if (exactReady) return exactReady;
  if (!isPayPerUseProvider(provider)) {
    const accountMatch = entries.find(
      (entry) =>
        isCatalogReady(entry) &&
        !isPayPerUseProvider(entry.provider) &&
        typeOf(entry.provider) === provider,
    );
    if (accountMatch) return accountMatch;
  }
  return entries.find((entry) => entry.provider === provider);
}

/**
 * Builds one clean list of selectable providers (each subscription family once + each connected
 * gateway once) with their live models and permission modes.
 */
export function buildUnifiedProviderCatalogs(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  typeOf: (provider: string) => string,
): UnifiedProviderCatalog[] {
  if (!entries || entries.length === 0) return [];
  const catalogs: UnifiedProviderCatalog[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!isCatalogReady(entry)) continue;
    const isGateway = isPayPerUseProvider(entry.provider);
    const provider = isGateway ? entry.provider : typeOf(entry.provider);
    if (seen.has(provider)) continue;
    seen.add(provider);
    catalogs.push({
      provider,
      label: displayLabelForProvider(provider, entry, isGateway),
      isGateway,
      models: entry.models ?? [],
      modes: entry.modes ?? [],
    });
  }
  return catalogs;
}

function modelEntryKey(provider: string, modelId: string | undefined): string {
  return `${provider}\u0000${modelId ?? ""}`;
}

export interface UnifiedCreateValidation {
  readonly ok: boolean;
  readonly reason?: string;
}

/** Validates a unified new-profile draft before Save, matching live coordinator rules. */
export function validateUnifiedNewProfile(draft: UnifiedNewProfileDraft): UnifiedCreateValidation {
  if (!draft.name.trim()) {
    return { ok: false, reason: "Give this profile a name." };
  }
  if (draft.models.length === 0) {
    return { ok: false, reason: "Add at least one model to this profile." };
  }
  const seen = new Set<string>();
  for (const entry of draft.models) {
    const key = modelEntryKey(entry.provider, entry.model);
    if (seen.has(key)) {
      return {
        ok: false,
        reason: `${entry.model ?? entry.provider} is listed twice. Keep each model once.`,
      };
    }
    seen.add(key);
  }
  const anchor = draft.models.find((entry) => !isPayPerUseProvider(entry.provider));
  if (!anchor) {
    return {
      ok: false,
      reason:
        "Include at least one provider model (Claude, Codex, or Antigravity) alongside a gateway model for now.",
    };
  }
  return { ok: true };
}

/**
 * Creates a unified profile with 1+ models across any providers. Derives the shared profile ID
 * silently from the first non-gateway model's provider type so it saves cleanly to the live
 * coordinator without requiring a restart.
 */
export function createUnifiedProfile(
  library: ProfileLibrary,
  workflowId: string,
  draft: UnifiedNewProfileDraft,
): { library: ProfileLibrary; id: string } {
  const check = validateUnifiedNewProfile(draft);
  if (!check.ok) throw new Error(check.reason ?? "Profile is incomplete.");
  const anchor = draft.models.find((entry) => !isPayPerUseProvider(entry.provider))!;
  const id = sharedProfileId(anchor.provider, workflowId);
  if (findProfile(library, id)) throw new Error(`Profile ${id} already exists.`);
  const cleanedModels: ProfileModelEntry[] = draft.models.map((entry) => {
    const next: ProfileModelEntry = { ...entry };
    for (const key of ["model", "modeId", "thinkingOptionId"] as const) {
      if (next[key] === "") delete next[key];
    }
    return next;
  });
  const base: AgentProfile = {
    id,
    name: draft.name.trim(),
    provider: anchor.provider,
    ...(draft.notes?.trim() ? { notes: draft.notes.trim() } : {}),
    ...(draft.instructions?.trim() ? { instructions: draft.instructions.trim() } : {}),
    ...(draft.nodeAccess ? { nodeAccess: draft.nodeAccess } : {}),
    workerProfileId: "",
    maxWorkers: 2,
  };
  const profile = withProfileModels(base, cleanedModels);
  return {
    id,
    library: {
      ...library,
      profiles: [...library.profiles, profile],
      defaultProfileId: library.defaultProfileId ?? id,
    },
  };
}
