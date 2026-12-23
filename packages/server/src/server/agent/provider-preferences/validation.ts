import type {
  AgentProfile,
  MutableDaemonConfig,
  SharedProviderPreferences,
} from "@getpaseo/protocol/messages";
import {
  materializeLegacyProfiles,
  sharedProfileDefinitions,
  canonicalProfileId,
  resolveProviderType,
} from "@getpaseo/protocol/provider-preferences";

export class ProviderPreferencesValidationError extends Error {
  constructor(
    readonly reference: string,
    message: string,
  ) {
    super(message);
    this.name = "ProviderPreferencesValidationError";
  }
}

export function validateProviderPreferences(input: {
  preferences: SharedProviderPreferences;
  providers: MutableDaemonConfig["providers"];
  legacyProfiles: readonly AgentProfile[];
  /** Version 2 profile library entries (including library-only / moved profiles). */
  libraryProfiles?: readonly AgentProfile[];
  /**
   * Worker links that were already saved and already broken before this change, from
   * `brokenWorkerLinkKeys`. They are not refused again, so one profile's old link cannot refuse
   * a save that never touched it. A link this change breaks is not in the set and is refused.
   */
  alreadyBrokenWorkerLinks?: ReadonlySet<string>;
}): void {
  const { preferences, providers } = input;
  const libraryById = new Map(
    (input.libraryProfiles ?? []).map((profile) => [profile.id, profile]),
  );
  for (const [providerType, group] of Object.entries(preferences.providers)) {
    const ids = new Set<string>();
    for (const workflow of group.workflows) {
      if (!workflow.id || ids.has(workflow.id))
        throw new ProviderPreferencesValidationError(
          workflow.id,
          "Workflow IDs must be unique within a provider.",
        );
      ids.add(workflow.id);
      if (
        workflow.provider !== providerType ||
        resolveProviderType(providerType, providers) !== providerType
      ) {
        throw new ProviderPreferencesValidationError(
          workflow.id,
          "Workflows must belong to a provider type, not an account.",
        );
      }
    }
    if (group.defaultWorkflowId !== null && !ids.has(group.defaultWorkflowId)) {
      throw new ProviderPreferencesValidationError(
        group.defaultWorkflowId,
        "The default workflow does not exist.",
      );
    }
  }
  for (const [id, binding] of Object.entries(preferences.legacyProfiles)) {
    const workflows = preferences.providers[binding.providerType]?.workflows ?? [];
    const canonical = `shared-profile/${encodeURIComponent(binding.providerType)}/${encodeURIComponent(binding.workflowId)}`;
    if (
      !workflows.some((workflow) => workflow.id === binding.workflowId) &&
      !libraryById.has(canonical)
    ) {
      throw new ProviderPreferencesValidationError(
        id,
        "Keep workflows referenced by legacy profiles or workers.",
      );
    }
  }
  for (const link of brokenWorkerLinks(input)) {
    if (input.alreadyBrokenWorkerLinks?.has(link.key)) continue;
    throw new ProviderPreferencesValidationError(
      link.reference,
      "Choose an existing worker with an explicit model and no worker team.",
    );
  }
}

type WorkerLinkInput = Pick<
  Parameters<typeof validateProviderPreferences>[0],
  "preferences" | "providers" | "legacyProfiles" | "libraryProfiles"
>;

/** The worker links that name no usable worker: a missing one, one with no model, or a team. */
function brokenWorkerLinks(input: WorkerLinkInput): { key: string; reference: string }[] {
  const { preferences, providers } = input;
  const sharedProfiles = sharedProfileDefinitions(preferences, providers);
  const byId = new Map<string, AgentProfile>();
  for (const profile of [
    ...materializeLegacyProfiles(preferences, providers),
    ...input.legacyProfiles,
    // List entries first, so a workflow's resolved definition replaces its list entry: the entry
    // leaves an inherited model unset, and only the definition carries the provider's default.
    ...(input.libraryProfiles ?? []),
    ...sharedProfiles,
  ]) {
    byId.set(profile.id, profile);
  }
  const broken: { key: string; reference: string }[] = [];
  for (const profile of sharedProfiles) {
    const references = [...(profile.workerProfileIds ?? [])];
    if (profile.workerProfileId) references.push(profile.workerProfileId);
    for (const reference of references) {
      const worker = byId.get(canonicalProfileId(reference, preferences, providers));
      // A worker kept only in the list inherits its provider's default model the same way.
      const model = worker?.model || preferences.providers[worker?.provider ?? ""]?.defaults.model;
      if (!worker || !model || worker.workerProfileId || worker.workerProfileIds?.length)
        broken.push({ key: JSON.stringify([profile.id, reference]), reference });
    }
  }
  return broken;
}

/** The links already broken in a saved state, for `alreadyBrokenWorkerLinks` on the next save. */
export function brokenWorkerLinkKeys(input: WorkerLinkInput): Set<string> {
  return new Set(brokenWorkerLinks(input).map((link) => link.key));
}
