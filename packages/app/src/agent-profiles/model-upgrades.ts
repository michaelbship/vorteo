import type { AgentModelDefinition, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type {
  AgentSnapshotPayload,
  ProviderCliUpdate,
  ProviderPreferences,
} from "@getpaseo/protocol/messages";
import { isDelegatedAgent } from "@getpaseo/protocol/agent-labels";
import { filterSelectableModels } from "@/provider-selection/model-catalog";

// Only recommend an upgrade when the family and variant survive a numeric version bump.
// Handles both dot-separated (gpt-6.2-astra) and hyphen-separated (claude-opus-5-5) versions,
// plus optional context-window suffixes ([1m]). Unknown naming schemes still appear in notices.
export function isSuccessor(previous: string | undefined, next: string) {
  const version = /^([^0-9]*?)(\d+(?:[.-]\d+)*)((?:[-_][a-z][a-z-]*)?(?:\[\d+m\])?)$/i;
  const from = previous?.match(version);
  const to = next.match(version);
  if (!from || !to || from[1] !== to[1] || from[3] !== to[3]) return false;
  const beforeSegments = from[2].split(/[.-]/);
  const afterSegments = to[2].split(/[.-]/);
  if (beforeSegments.some((s) => s.length >= 6) || afterSegments.some((s) => s.length >= 6)) {
    return false;
  }
  const before = beforeSegments.map(Number);
  const after = afterSegments.map(Number);
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    const delta = (after[i] ?? 0) - (before[i] ?? 0);
    if (delta) return delta > 0;
  }
  return false;
}

function parseHarnessSemver(value: string): [number, number, number] | null {
  const match = value.match(/\bv?(\d+)\.(\d+)\.(\d+)\b/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * Escalate a harness update to the sidebar when models explicitly require it or when the
 * installed CLI is meaningfully behind (major/minor bump or at least 5 patch releases).
 * Smaller patch updates remain quietly available in Settings and the Model Browser.
 */
export function shouldSurfaceHarnessNotice(update: ProviderCliUpdate | undefined): boolean {
  if (!update) return false;
  if (update.affectedModels.length > 0) return true;
  if (!update.latestVersion) return false;
  const installed = parseHarnessSemver(update.installedVersion);
  const latest = parseHarnessSemver(update.latestVersion);
  if (!installed || !latest) return false;
  if (latest[0] !== installed[0]) return latest[0] > installed[0];
  if (latest[1] !== installed[1]) return latest[1] > installed[1];
  return latest[2] - installed[2] >= 5;
}

export function releaseModels(entries: ProviderSnapshotEntry[]) {
  const models = new Map<string, AgentModelDefinition>();
  for (const entry of entries) {
    if (!entry.enabled || entry.status !== "ready") continue;
    for (const model of filterSelectableModels(entry.models ?? null) ?? []) {
      if (!models.has(model.id)) models.set(model.id, model);
    }
  }
  return [...models.values()];
}

export function recommendedReasoning(model: AgentModelDefinition) {
  const choices = model.thinkingOptions ?? [];
  const preferred = [model.metadata?.defaultReasoningEffort, model.defaultThinkingOptionId];
  for (const id of preferred) {
    if (typeof id === "string" && choices.some((option) => option.id === id)) return id;
  }
  return choices.find((option) => option.isDefault)?.id ?? "";
}

export function upgradeGroup(
  group: ProviderPreferences,
  selected: ReadonlySet<string>,
  model: string,
  reasoning: string,
  standardSpeed: boolean,
) {
  return {
    ...group,
    workflows: group.workflows.map((profile) => {
      if (!selected.has(profile.id)) return profile;
      const updated = { ...profile, model, thinkingOptionId: reasoning };
      if (standardSpeed) {
        updated.featureValues = { ...profile.featureValues, service_tier: "default" };
        delete updated.featureValues.fast_mode;
      }
      return updated;
    }),
  };
}

export function canUpgradeThread(agent: AgentSnapshotPayload, modelId: string) {
  return Boolean(
    agent.workspaceId &&
    agent.profile &&
    !agent.archivedAt &&
    !agent.activeTurn &&
    (agent.status === "idle" || agent.status === "closed") &&
    !agent.createdByAgentId &&
    !isDelegatedAgent(agent) &&
    !agent.pendingPermissions.length &&
    !agent.profile.name.endsWith(" (modified)") &&
    isSuccessor(agent.model ?? undefined, modelId),
  );
}

export function newModelIds(
  known: readonly string[] | undefined,
  available: string[],
  configured: (string | undefined)[],
) {
  // Seed a new device quietly, except when a saved profile already has a clear successor.
  return available.filter((id) =>
    known
      ? !known.includes(id)
      : configured.some((source) => isSuccessor(source, id)) &&
        !available.some((other) => isSuccessor(id, other)),
  );
}

function baseReleaseModelId(id: string): string {
  return id.replace(/\[\d+m\]$/i, "").toLowerCase();
}

/** Names up to two new models explicitly in the sidebar banner before summarizing with +N. */
export function formatReleaseNoticeTitle(additions: readonly { label: string }[]): string {
  if (!additions.length) return "";
  if (additions.length === 1) return additions[0].label;
  if (additions.length === 2) return `${additions[0].label} & ${additions[1].label}`;
  return `${additions[0].label}, ${additions[1].label} +${additions.length - 2}`;
}

/**
 * Returns the model IDs to mark acknowledged after applying an upgrade: the applied model plus any
 * context-window sibling (such as `claude-opus-5-6[1m]`) sharing the same base release ID.
 * Unrelated new models remain unacknowledged so they stay visible until reviewed.
 */
export function acknowledgedReleaseModelIds(
  appliedModelId: string,
  additions: readonly { id: string }[],
): string[] {
  const base = baseReleaseModelId(appliedModelId);
  const ids = new Set<string>([appliedModelId]);
  for (const item of additions) {
    if (baseReleaseModelId(item.id) === base) ids.add(item.id);
  }
  return [...ids];
}

/** Pre-select saved profiles whose effective model is an older version in the target family. */
export function defaultSelectedProfileIds(
  group: ProviderPreferences,
  targetModelId: string,
): Set<string> {
  const ids = new Set<string>();
  for (const profile of group.workflows) {
    const current = profile.model ?? group.defaults.model;
    if (current && current !== targetModelId && isSuccessor(current, targetModelId)) {
      ids.add(profile.id);
    }
  }
  return ids;
}

const PROVIDER_RELEASE_PAGES: Record<string, { label: string; url: string }> = {
  claude: {
    label: "Claude release notes",
    url: "https://platform.claude.com/docs/en/release-notes/overview",
  },
  codex: {
    label: "OpenAI models",
    url: "https://developers.openai.com/api/docs/models",
  },
  copilot: {
    label: "Copilot models",
    url: "https://docs.github.com/en/copilot/reference/ai-models/supported-models",
  },
  antigravity: {
    label: "Gemini models",
    url: "https://ai.google.dev/gemini-api/docs/models",
  },
  grok: {
    label: "Grok models",
    url: "https://docs.x.ai/docs/models",
  },
};

function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Official release notes or models documentation link for a provider/model, when known. */
export function modelReleaseNotesUrl(
  provider: string,
  model?: AgentModelDefinition,
): { label: string; url: string } | null {
  const metadataUrl =
    safeHttpsUrl(model?.metadata?.releaseNotesUrl) ?? safeHttpsUrl(model?.metadata?.docsUrl);
  if (metadataUrl) return { label: "Release notes", url: metadataUrl };
  return PROVIDER_RELEASE_PAGES[provider.toLowerCase()] ?? null;
}
