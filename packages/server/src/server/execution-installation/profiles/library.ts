import { isDeepStrictEqual } from "node:util";
import {
  profileModels,
  type AgentProfile,
  type ProfileLibrary,
  type ProfileModelEntry,
} from "@getpaseo/protocol/agent-profile";
import type { ProviderPreferences } from "@getpaseo/protocol/messages";
import {
  isLibraryOnlyProfile,
  projectedModelIndex,
  sharedProfileType,
  UNIVERSAL_PROFILE_PROVIDER_SCOPE,
} from "@getpaseo/protocol/profile-library-migration";
import { canonicalProfileId } from "@getpaseo/protocol/provider-preferences";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import { linesThatCannotRun } from "@getpaseo/protocol/profile-permission-level";

export class ProfileLibraryInvalid extends Error {
  constructor(
    readonly profileId: string,
    message: string,
  ) {
    super(message);
    this.name = "ProfileLibraryInvalid";
  }
}

/**
 * The stored list could not be read when the coordinator started (a later version, or a
 * damaged file). It stays untouched until a restart finds it readable, so no list is saved.
 */
export class ProfileListUnavailable extends Error {
  readonly code = "profile_list_unavailable";
  constructor() {
    super(
      "The shared profile list can't be read, so it can't be saved. Restore the file and restart Vorteo; per-provider profiles can still be edited meanwhile.",
    );
    this.name = "ProfileListUnavailable";
  }
}

/**
 * A list save was refused because its list could not be written to `library.json` (or an earlier
 * unfinished save still waits for it). The groups were put back, so nothing changed. Saving again
 * once the coordinator can write its state folder can succeed.
 */
export class ProfileListNotSaved extends Error {
  readonly code = "profile_list_not_saved";
  constructor(cause: string) {
    super(
      `The profile list could not be written (${cause}). Nothing was saved. Free some space or fix the coordinator's state folder, then save again.`,
    );
    this.name = "ProfileListNotSaved";
  }
}

/**
 * A list save could neither be finished nor undone: its groups may be on disk while its list is
 * only in the pending record. It may still apply once the state folder can be written.
 */
export class ProfileSaveUnfinished extends Error {
  readonly code = "profile_save_unfinished";
  constructor(cause: string) {
    super(
      `Vorteo could not finish this save or undo it (${cause}). It may still apply once the state folder can be written. Reload before editing again.`,
    );
    this.name = "ProfileSaveUnfinished";
  }
}

/** Version 2 fields; older readers of the per-provider groups never see them. */
const LIBRARY_ONLY_FIELDS = ["profileVersion", "models", "legacyIds", "isDefault"] as const;
const MODEL_FIELDS = ["model", "modeId", "thinkingOptionId", "featureValues"] as const;

/**
 * COMPAT(profileLibrary): added 2026-12-09. Writes a saved list back into the per-provider
 * groups that older daemons, apps and coordinators read. Each profile keeps its id and
 * appears as one workflow carrying the model older readers can launch (see
 * `projectedModelIndex`). Group settings, unchanged inherited values and worker references
 * keep their stored form so an unchanged profile causes no churn.
 */
export function projectLibraryToProviders(
  library: ProfileLibrary,
  previous: Readonly<Record<string, ProviderPreferences>>,
): Record<string, ProviderPreferences> {
  assertLibrary(library, previous);
  const groups: Record<string, ProviderPreferences> = {};
  for (const [type, group] of Object.entries(previous)) {
    groups[type] = { ...structuredClone(group), workflows: [] };
  }
  for (const profile of library.profiles) {
    // Profiles whose models moved wholly off their id's legacy provider, or provider-neutral
    // (`shared-profile/any/...`) profiles, live authoritatively in `library.json` and are not
    // projected into legacy per-provider workflow groups that cannot represent them.
    if (isLibraryOnlyProfile(profile)) continue;
    const type = sharedProfileType(profile.id) as string;
    const workflowId = decodeURIComponent(profile.id.split("/")[2]);
    groups[type] ??= {
      defaults: {},
      preferredModels: [],
      preferredThinkingOptions: [],
      workflows: [],
      defaultWorkflowId: null,
    };
    const prior = previous[type]?.workflows.find((workflow) => workflow.id === workflowId);
    groups[type].workflows.push(
      legacyWorkflow({ profile, type, workflowId, prior, group: groups[type], previous }),
    );
  }
  const defaultProfile = library.defaultProfileId
    ? library.profiles.find((profile) => profile.id === library.defaultProfileId)
    : undefined;
  const defaultType =
    defaultProfile && !isLibraryOnlyProfile(defaultProfile)
      ? sharedProfileType(defaultProfile.id)
      : undefined;
  for (const [type, group] of Object.entries(groups)) {
    const ids = group.workflows.map((workflow) => workflow.id);
    if (type === defaultType && library.defaultProfileId) {
      group.defaultWorkflowId = decodeURIComponent(library.defaultProfileId.split("/")[2]);
    } else if (!group.defaultWorkflowId || !ids.includes(group.defaultWorkflowId)) {
      group.defaultWorkflowId = ids[0] ?? null;
    }
  }
  return groups;
}

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/** Refuses what the profile library, resolver or editor cannot represent. */
function assertLibrary(
  library: ProfileLibrary,
  previous: Readonly<Record<string, ProviderPreferences>>,
): void {
  const knownTypes = new Set<string>([...Object.keys(previous), ...BUILTIN_PROVIDER_IDS]);
  const ids = new Set<string>();
  for (const profile of library.profiles) {
    if (!profile.id.split("/").every(decodable))
      throw new ProfileLibraryInvalid(profile.id, "This profile id is not valid.");
    const type = sharedProfileType(profile.id);
    if (type === undefined)
      throw new ProfileLibraryInvalid(profile.id, "A shared profile id names its provider scope.");
    const workflowId = decodeURIComponent(profile.id.split("/")[2] ?? "");
    if (workflowId.trim() === "")
      throw new ProfileLibraryInvalid(profile.id, "This profile id is missing its workflow name.");
    if (type !== UNIVERSAL_PROFILE_PROVIDER_SCOPE && !knownTypes.has(type))
      throw new ProfileLibraryInvalid(
        profile.id,
        `No environment has a provider of type "${type}" for this profile.`,
      );
    if (profile.name.trim() === "")
      throw new ProfileLibraryInvalid(profile.id, "Give this profile a name.");
    if (ids.has(profile.id))
      throw new ProfileLibraryInvalid(profile.id, "Profile ids must be unique.");
    ids.add(profile.id);
    assertProfileModels(profile);
  }
  if (library.defaultProfileId && !ids.has(library.defaultProfileId))
    throw new ProfileLibraryInvalid(library.defaultProfileId, "The default profile is missing.");
}

/** Refuses a profile's model list that the resolver cannot launch as saved. */
function assertProfileModels(profile: AgentProfile): void {
  const entries = profileModels(profile);
  if (entries.length === 0)
    throw new ProfileLibraryInvalid(profile.id, "Add at least one model to this profile.");
  const models = new Set<string>();
  for (const entry of entries) {
    if (!entry.provider?.trim())
      throw new ProfileLibraryInvalid(
        profile.id,
        `${profile.name} has a model entry without a provider.`,
      );
    const key = `${entry.provider}\u0000${entry.model ?? ""}`;
    if (models.has(key))
      throw new ProfileLibraryInvalid(
        profile.id,
        `${profile.name} lists ${entry.model ?? "the same model"} twice. Keep each model once.`,
      );
    models.add(key);
  }
  // A line no mode fits at the level would keep its wider saved mode for a reader that
  // ignores the level.
  // KNOWN-LIMITATION(profile-save-account-lines-unchecked): a line naming an account id rather
  // than a provider type is not checked here, because the list service holds no account
  // ancestry at save time; accepted because the editor resolves accounts and refuses such a save,
  // and the launch passes the line over; to close: give the service the environments' provider
  // settings and map each line with resolveProviderType.
  const [blocked] = linesThatCannotRun(profile, entries, (provider) => provider);
  if (blocked)
    throw new ProfileLibraryInvalid(
      profile.id,
      `${profile.name}: ${blocked.model ?? blocked.provider} cannot run at this permission level. Remove it or choose another level.`,
    );
}

function legacyWorkflow(input: {
  profile: AgentProfile;
  type: string;
  workflowId: string;
  prior: AgentProfile | undefined;
  group: ProviderPreferences;
  previous: Readonly<Record<string, ProviderPreferences>>;
}): AgentProfile {
  const { profile, type, workflowId, prior, group } = input;
  // KNOWN-LIMITATION(legacy-sees-one-model): older readers see only the profile's first model
  // from the provider type in its id, and launch it exactly; accepted because they cannot run
  // ordered models, and that model is one the owner accepted for this profile; to close: retire
  // older readers after the COMPAT window.
  const entry: ProfileModelEntry = profileModels(profile)[projectedModelIndex(profile)];
  const workflow: AgentProfile = { ...structuredClone(profile), id: workflowId, provider: type };
  for (const field of [...LIBRARY_ONLY_FIELDS, ...MODEL_FIELDS]) delete workflow[field];
  for (const field of MODEL_FIELDS) {
    if (entry[field] !== undefined) workflow[field] = structuredClone(entry[field]) as never;
  }
  const defaults = group.defaults as Record<string, unknown>;
  const record = workflow as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    // Values the group supplies stay inherited unless the stored workflow already set them. A
    // model is never dropped: a profile with no model of its own has none in the list, so a
    // model here is one the owner pinned, even when it equals the group's default model.
    if (key === "model" || (prior && key in prior)) continue;
    if (key in defaults && isDeepStrictEqual(defaults[key], record[key])) delete record[key];
  }
  if (isDeepStrictEqual(record.featureValues, {})) delete record.featureValues;
  keepStoredWorkerReferences(workflow, prior, input.previous);
  return workflow;
}

/** A worker reference that still names the same profile keeps the form it was saved in. */
function keepStoredWorkerReferences(
  workflow: AgentProfile,
  prior: AgentProfile | undefined,
  previous: Readonly<Record<string, ProviderPreferences>>,
): void {
  if (!prior) return;
  const preferences = {
    version: 1 as const,
    revision: 0,
    providers: { ...previous },
    legacyProfiles: {},
  };
  const same = (a: string, b: string) =>
    canonicalProfileId(a, preferences, {}) === canonicalProfileId(b, preferences, {});
  if (
    workflow.workerProfileId &&
    prior.workerProfileId &&
    same(workflow.workerProfileId, prior.workerProfileId)
  )
    workflow.workerProfileId = prior.workerProfileId;
  if (
    workflow.workerProfileIds &&
    prior.workerProfileIds &&
    workflow.workerProfileIds.length === prior.workerProfileIds.length &&
    workflow.workerProfileIds.every((id, index) => same(id, prior.workerProfileIds?.[index] ?? ""))
  )
    workflow.workerProfileIds = prior.workerProfileIds;
}
