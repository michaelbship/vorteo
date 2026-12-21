import type { AgentProfile, ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import type { SelectFieldDisplay, SelectFieldOption } from "@/components/ui/select-field";
import type { DeletionImpact } from "@/execution-installation/profile-library-request";
import type { SnapshotModel, UnifiedProviderCatalog } from "./unified-model-picker-model";

export function findProviderCatalog(
  catalogs: readonly UnifiedProviderCatalog[],
  provider: string,
): UnifiedProviderCatalog | undefined {
  return catalogs.find((catalog) => catalog.provider === provider);
}

export function findCatalogModel(
  catalog: UnifiedProviderCatalog | undefined,
  modelId: string | undefined,
): SnapshotModel | undefined {
  if (!catalog || !modelId) return undefined;
  return catalog.models.find((model) => model.id === modelId);
}

export function providerDisplay(
  catalogs: readonly UnifiedProviderCatalog[],
  provider: string,
): SelectFieldDisplay {
  const match = findProviderCatalog(catalogs, provider);
  if (!match) return { label: provider };
  return {
    label: match.isGateway ? `${match.label} (Gateway)` : match.label,
  };
}

export function modelDisplay(
  catalog: UnifiedProviderCatalog | undefined,
  modelId: string | undefined,
): SelectFieldDisplay {
  if (!modelId) return { label: "Account default" };
  const match = findCatalogModel(catalog, modelId);
  return { label: match?.label ?? modelId };
}

export function effortSelectOptions(model: SnapshotModel | undefined): SelectFieldOption<string>[] {
  const items = model?.thinkingOptions ?? [];
  if (items.length === 0) return [];
  return [
    { id: "", value: "", label: "Default effort" },
    ...items.map((opt) => ({ id: opt.id, value: opt.id, label: opt.label })),
  ];
}

export function effortDisplay(
  model: SnapshotModel | undefined,
  thinkingOptionId: string | undefined,
): SelectFieldDisplay {
  if (!thinkingOptionId) return { label: "Default" };
  const match = model?.thinkingOptions?.find((opt) => opt.id === thinkingOptionId);
  return { label: match?.label ?? thinkingOptionId };
}

export function modeSelectOptions(
  catalog: UnifiedProviderCatalog | undefined,
): SelectFieldOption<string>[] {
  const items = catalog?.modes ?? [];
  if (items.length === 0) return [];
  return [
    { id: "", value: "", label: "Default permissions" },
    ...items.map((mode) => ({ id: mode.id, value: mode.id, label: mode.label })),
  ];
}

export function modeDisplay(
  catalog: UnifiedProviderCatalog | undefined,
  modeId: string | undefined,
): SelectFieldDisplay {
  if (!modeId) return { label: "Default" };
  const match = catalog?.modes.find((mode) => mode.id === modeId);
  return { label: match?.label ?? modeId };
}

export function filterCatalogModels(
  models: readonly SnapshotModel[],
  query: string,
): readonly SnapshotModel[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return models;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return models.filter((model) => {
    const haystack = `${model.label} ${model.id}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

/** An older coordinator cannot detach incoming references, including aliases. */
export function linkedProfiles(library: ProfileLibrary, target: AgentProfile): string[] {
  return library.profiles
    .filter(
      (profile) =>
        profile.id !== target.id &&
        [profile.workerProfileId, ...(profile.workerProfileIds ?? [])].some(
          (id) =>
            id &&
            (id === target.id ||
              library.aliases[id] === target.id ||
              target.legacyIds?.includes(id)),
        ),
    )
    .map((profile) => profile.name);
}

function names(items: { name: string }[]) {
  return items.map((item) => item.name).join(", ") || "none";
}

export function deletionDetails(impact: DeletionImpact) {
  const lines: string[] = [];
  for (const profile of impact.affected) {
    lines.push(
      `${profile.name} loses the link to ${impact.target.name}. Remaining helpers: ${names(profile.remaining)}.`,
    );
  }
  if (impact.outgoingHelpers?.length) {
    lines.push(
      `Links from ${impact.target.name} to ${names(impact.outgoingHelpers)} will be removed.`,
    );
  }
  for (const change of impact.defaultChanges ?? []) {
    if (change.kind === "helpers") {
      lines.push(
        `${change.provider} default helpers: ${names(change.previous)} → ${names(change.replacement)}.`,
      );
    } else {
      const scope = change.kind === "provider" ? change.provider : "Installation";
      lines.push(
        `${scope} default: ${change.previous?.name ?? "none"} → ${change.replacement?.name ?? "none"}.`,
      );
    }
  }
  if (!impact.defaultChanges?.length) {
    if (impact.defaultChanged) {
      lines.push(`New default agent profile: ${impact.nextDefault?.name ?? "none"}.`);
    }
    if (impact.providerDefaults.length) {
      lines.push(`Default helpers change for ${impact.providerDefaults.join(", ")}.`);
    }
  }
  return lines.join("\n");
}
