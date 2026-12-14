import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { AgentFeature, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { resolveProviderType } from "@getpaseo/protocol/provider-preferences";
import { findModelByReference } from "@/provider-selection/model-catalog";
import { permissionModeLabel, profilePermissionMismatch } from "./permission-mismatch";
import { effectiveModel, effectiveReasoning } from "./shared-choices";
import { shortModelName } from "./model-name";
import type { AgentProfileSeed } from "./internal/profile-form-model";

export interface ThreadProfileSettings {
  // The workspace catalog resolves launch choices. The home catalog still supplies caption labels.
  entry?: ProviderSnapshotEntry | null;
  model?: string | null;
  thinkingOptionId?: string | null;
  configuredModel?: string | null;
  configuredThinkingOptionId?: string | null;
  features?: readonly ReportedProfileFeature[];
}

type ReportedProfileFeature = Pick<AgentFeature, "id" | "value"> & {
  options?: readonly { id: string; label: string }[];
};

interface PresentationInput {
  existingConversation?: boolean;
  selectedProfileId?: string;
  definitions: AgentProfile[] | null;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  currentProvider?: string;
  currentModeId?: string | null;
  currentModel?: string | null;
  currentThinkingOptionId?: string | null;
  threadSettings?: ThreadProfileSettings;
  accountIndependent: boolean;
  providers: Parameters<typeof resolveProviderType>[1];
}

export function presentationChoices(input: PresentationInput) {
  const definition = input.definitions?.find((row) => row.id === input.selectedProfileId);
  const provider = input.currentProvider ?? definition?.provider;
  const entry = input.entries?.find((row) => row.provider === provider);
  const reasoning = effectiveReasoning({
    entry,
    model: input.currentModel ?? definition?.model,
    thinkingOptionId: input.existingConversation
      ? input.currentThinkingOptionId
      : (input.currentThinkingOptionId ?? definition?.thinkingOptionId),
  });
  const runningModelLabel = input.existingConversation
    ? resolveConversationModelLabel(entry, input.currentModel)
    : undefined;
  return {
    ...runningConversationPresentation(input, definition, entry, reasoning?.id),
    runningModelLabel,
    reasoningLabel: reasoning?.label,
  };
}

function resolveConversationModelLabel(
  entry: ProviderSnapshotEntry | undefined,
  currentModel: string | null | undefined,
): string | undefined {
  const modelId = currentModel?.trim();
  if (!modelId) return undefined;
  return findModelByReference(entry?.models ?? null, modelId)?.label ?? shortModelName(modelId);
}

function runningConversationPresentation(
  input: PresentationInput,
  definition: AgentProfile | undefined,
  entry: ProviderSnapshotEntry | undefined,
  reasoningId: string | undefined,
) {
  if (!input.existingConversation) return { conversation: undefined, saveSeed: undefined };
  const comparison = conversationProfileComparison(input);
  const linkedMatch =
    definition && comparison?.catalogReady ? comparison.match(definition, true) : "unknown";
  const matchedProfile =
    !definition && comparison
      ? input.definitions?.find((profile) => comparison.match(profile) === "match")
      : undefined;
  const conversation = unmatchedConversation(
    input,
    definition,
    entry,
    reasoningId,
    linkedMatch,
    matchedProfile?.name,
  );
  const saveSeed =
    conversation &&
    (!definition || linkedMatch === "differs") &&
    comparison &&
    input.definitions?.every((profile) => comparison.match(profile) === "differs")
      ? comparison.seed
      : undefined;
  return { conversation, saveSeed };
}

type ProfileMatch = "match" | "differs" | "unknown";

interface ConversationProfileComparison {
  seed: AgentProfileSeed;
  match: (profile: AgentProfile, linked?: boolean) => ProfileMatch;
  catalogReady: boolean;
}

function conversationProfileComparison(
  input: PresentationInput,
): ConversationProfileComparison | undefined {
  const { currentProvider, definitions, threadSettings } = input;
  if (!currentProvider || !definitions || !threadSettings) return undefined;
  const { entry, features } = threadSettings;
  if (!features || !entry) return undefined;
  if (entry.status !== "ready" && entry.status !== "loading") return undefined;
  const catalog = entry.status === "ready" ? entry : undefined;
  const providerType = resolveProviderType(currentProvider, input.providers);
  const actual = resolveProfileChoices(catalog, providerType, {
    model: threadSettings.model,
    thinkingOptionId: threadSettings.thinkingOptionId,
    modeId: input.currentModeId,
  });
  if (!threadSettings.model?.trim() || !actual) return undefined;

  return {
    seed: { provider: currentProvider, ...actual },
    catalogReady: Boolean(catalog),
    match(profile, linked = false) {
      if (!matchesAccount(input, profile.provider, providerType)) return "differs";
      return compareSavedProfile(
        actual,
        profile,
        catalog,
        providerType,
        features,
        threadSettings,
        linked,
      );
    },
  };
}

type ProfileChoices = Pick<AgentProfileSeed, "modelId" | "thinkingOptionId" | "modeId">;

function resolveProfileChoices(
  catalog: ProviderSnapshotEntry | undefined,
  providerType: string,
  choices: {
    model?: string | null;
    thinkingOptionId?: string | null;
    modeId?: string | null;
  },
): ProfileChoices | undefined {
  const modeId = choices.modeId?.trim() || undefined;
  const explicitReasoning = profileReasoningId(providerType, choices.thinkingOptionId);
  if (!catalog) {
    const modelId = choices.model?.trim();
    return modelId && explicitReasoning && modeId
      ? { modelId, thinkingOptionId: explicitReasoning, modeId }
      : undefined;
  }
  const model = effectiveModel(catalog, choices.model);
  if (!model || (!modeId && catalog.modes?.length !== 0)) return undefined;
  const thinkingOptionId = effectiveReasoning({
    entry: catalog,
    model: choices.model,
    thinkingOptionId: explicitReasoning,
  })?.id;
  if (
    model.thinkingOptions?.length &&
    !model.thinkingOptions.some((option) => option.id === thinkingOptionId)
  )
    return undefined;
  return { modelId: model.id, thinkingOptionId, modeId };
}

function profileReasoningId(providerType: string, id?: string | null) {
  const value = id?.trim();
  // Codex and Claude accept "default" as the provider's default reasoning level.
  return value === "default" && (providerType === "codex" || providerType === "claude")
    ? undefined
    : value || undefined;
}

function compareSavedProfile(
  actual: ProfileChoices,
  profile: AgentProfile,
  catalog: ProviderSnapshotEntry | undefined,
  providerType: string,
  features: NonNullable<ThreadProfileSettings["features"]>,
  threadSettings: ThreadProfileSettings,
  linked: boolean,
): ProfileMatch {
  const profileModel = profile.model?.trim();
  const modelMatch =
    linked && !profileModel
      ? compareLinkedModelDefault(threadSettings.configuredModel, catalog)
      : compareSavedModel(actual.modelId, profileModel, catalog);
  const profileReasoning = profileReasoningId(providerType, profile.thinkingOptionId);
  const followsLinkedReasoningDefault =
    linked &&
    !profileReasoning &&
    !profileReasoningId(providerType, threadSettings.configuredThinkingOptionId);
  return combineMatches([
    modelMatch,
    followsLinkedReasoningDefault
      ? "match"
      : compareSavedReasoning(actual.thinkingOptionId, profileModel, profileReasoning, catalog),
    compareSavedMode(actual.modeId, profile.modeId, catalog),
    compareProfileFeatures(providerType, features, profile.featureValues),
  ]);
}

function compareLinkedModelDefault(
  configuredModel: string | null | undefined,
  catalog: ProviderSnapshotEntry | undefined,
): ProfileMatch {
  const configured = configuredModel?.trim();
  if (!configured) return "match";
  // Both draft launch paths write the default into config, so a different ID could be a launch copy.
  const resolved = effectiveModel(catalog, configured);
  const providerDefault = effectiveModel(catalog, undefined);
  return resolved && resolved.id === providerDefault?.id ? "match" : "unknown";
}

function combineMatches(fields: readonly ProfileMatch[]): ProfileMatch {
  if (fields.includes("differs")) return "differs";
  return fields.includes("unknown") ? "unknown" : "match";
}

function compareSavedModel(
  actual: string | undefined,
  saved: string | undefined,
  catalog: ProviderSnapshotEntry | undefined,
): ProfileMatch {
  if (!catalog) return saved === actual ? "match" : "unknown";
  const model = effectiveModel(catalog, saved);
  if (model) return model.id === actual ? "match" : "differs";
  return catalog.models && saved ? "differs" : "unknown";
}

function compareSavedReasoning(
  actual: string | undefined,
  savedModel: string | undefined,
  savedReasoning: string | undefined,
  catalog: ProviderSnapshotEntry | undefined,
): ProfileMatch {
  const model = effectiveModel(catalog, savedModel);
  if (
    model?.thinkingOptions?.length &&
    savedReasoning &&
    !model.thinkingOptions.some((option) => option.id === savedReasoning)
  )
    return "differs";
  const effective = effectiveReasoning({
    entry: catalog,
    model: savedModel,
    thinkingOptionId: savedReasoning,
  })?.id;
  if (!effective && (!model || model.thinkingOptions?.length)) return "unknown";
  return effective === actual ? "match" : "differs";
}

function compareSavedMode(
  actual: string | undefined,
  saved: string | undefined,
  catalog: ProviderSnapshotEntry | undefined,
): ProfileMatch {
  const mode = saved?.trim() || catalog?.defaultModeId || undefined;
  if (!mode && catalog?.modes?.length !== 0) return "unknown";
  return mode === actual ? "match" : "differs";
}

function compareProfileFeatures(
  providerType: string,
  features: NonNullable<ThreadProfileSettings["features"]>,
  pinned: AgentProfile["featureValues"],
): ProfileMatch {
  return combineMatches(
    profileFeaturePins(providerType, pinned).map(([id, value]) => {
      const feature = features.find((candidate) => candidate.id === id);
      if (!feature) return "unknown";
      const expected =
        providerType === "codex" && id === "service_tier" && value === "fast"
          ? codexFastTier(feature)
          : value;
      if (expected === undefined) return "unknown";
      return feature.value === expected ? "match" : "differs";
    }),
  );
}

function codexFastTier(feature: ReportedProfileFeature): string | undefined {
  const options = feature.options;
  if (!options?.length) return undefined;
  if (options.some((option) => option.id === "fast")) return "fast";
  return options.find((option) => option.label.toLowerCase() === "fast")?.id ?? "default";
}

function profileFeaturePins(providerType: string, pins: AgentProfile["featureValues"]) {
  if (providerType !== "codex") return Object.entries(pins ?? {});
  const { fast_mode: fastMode, ...features } = pins ?? {};
  // COMPAT(codexFastPreference): remove after 2027-03-29 once saved Fast preferences migrate.
  if (fastMode && typeof features.service_tier !== "string") features.service_tier = "fast";
  return Object.entries(features);
}

function unmatchedConversation(
  input: PresentationInput,
  definition: AgentProfile | undefined,
  entry: ProviderSnapshotEntry | undefined,
  reasoningId?: string,
  linkedMatch: ProfileMatch = "unknown",
  matchingProfileName?: string,
) {
  const { currentProvider, currentModel, currentModeId } = input;
  const modelId = currentModel?.trim() ?? "";
  const models = entry?.models ?? null;
  const model = findModelByReference(models, modelId);
  const providerType = currentProvider && resolveProviderType(currentProvider, input.providers);
  if (input.selectedProfileId && !input.definitions) return undefined;
  if (definition) {
    const matches =
      linkedMatch === "unknown"
        ? matchesCaptionProfile(input, definition, entry, model?.id, reasoningId)
        : linkedMatch === "match";
    if (matches) return undefined;
  }
  return {
    providerLabel: providerType?.split("-account-")[0],
    modelLabel: model?.label ?? (modelId ? shortModelName(modelId) : undefined),
    modeLabel: currentModeId ? permissionModeLabel(currentModeId, entry) : undefined,
    ...(matchingProfileName ? { matchingProfileName } : {}),
  };
}

// Keep the existing caption checks when the catalog cannot resolve both configurations.
function matchesCaptionProfile(
  input: PresentationInput,
  definition: AgentProfile,
  entry: ProviderSnapshotEntry | undefined,
  canonicalModelId: string | undefined,
  reasoningId: string | undefined,
) {
  const { currentProvider, currentModeId, currentModel } = input;
  const providerType = currentProvider && resolveProviderType(currentProvider, input.providers);
  const providerMatches = matchesAccount(input, definition.provider, providerType);
  const modelMatches = matchesModel(
    definition.model,
    currentModel ?? "",
    canonicalModelId,
    entry?.models ?? null,
  );
  const reasoningMatches =
    !definition.thinkingOptionId || !reasoningId || definition.thinkingOptionId === reasoningId;
  return (
    providerMatches &&
    modelMatches &&
    reasoningMatches &&
    !profilePermissionMismatch(definition, currentModeId, entry)
  );
}

function matchesModel(
  presetModel: string | undefined,
  modelId: string,
  canonicalId: string | undefined,
  models: ProviderSnapshotEntry["models"] | null,
) {
  if (!presetModel || !modelId) return true;
  return (
    (findModelByReference(models ?? null, presetModel)?.id ?? presetModel) ===
    (canonicalId ?? modelId)
  );
}

function matchesAccount(input: PresentationInput, presetProvider: string, providerType?: string) {
  if (!input.currentProvider || input.currentProvider === presetProvider) return true;
  return (
    input.accountIndependent &&
    resolveProviderType(presetProvider, input.providers) === providerType
  );
}
