import {
  profileModels,
  withProfileModels,
  type AgentProfile,
  type ProfileLibrary,
  type ProfileModelEntry,
} from "@getpaseo/protocol/agent-profile";
import { sharedProfileType } from "@getpaseo/protocol/profile-library-migration";
import { sharedProfileId } from "@getpaseo/protocol/provider-preferences";
import { unchangedSubmitValue, type AgentProfileValue } from "../internal/profile-form-model";

/**
 * Pure edits for the Settings > Profiles editor. Every model change goes through
 * `withProfileModels`, so the version 1 fields older readers launch stay equal to the
 * first model.
 */

export interface ProfileGroups {
  multiModel: AgentProfile[];
  singleModel: AgentProfile[];
}

/** One list, split the same way for every provider: several models, or one. */
export function groupProfiles(library: ProfileLibrary): ProfileGroups {
  const multiModel: AgentProfile[] = [];
  const singleModel: AgentProfile[] = [];
  for (const profile of library.profiles) {
    (profileModels(profile).length > 1 ? multiModel : singleModel).push(profile);
  }
  return { multiModel, singleModel };
}

export function findProfile(library: ProfileLibrary, id: string): AgentProfile | undefined {
  return library.profiles.find((profile) => profile.id === id);
}

export function replaceProfile(library: ProfileLibrary, profile: AgentProfile): ProfileLibrary {
  if (!findProfile(library, profile.id)) throw new Error(`Unknown profile ${profile.id}.`);
  return {
    ...library,
    profiles: library.profiles.map((item) => (item.id === profile.id ? profile : item)),
  };
}

/**
 * Adds a profile saved from the profile page's create form: the page's profile-wide fields and
 * one model of the provider type. The first profile of an empty list becomes the default.
 */
export function createProfile(
  library: ProfileLibrary,
  providerType: string,
  workflowId: string,
  value: AgentProfileValue,
): { library: ProfileLibrary; id: string } {
  const id = sharedProfileId(providerType, workflowId);
  if (findProfile(library, id)) throw new Error(`Profile ${id} already exists.`);
  // The form is locked to the chosen provider type; a model of another provider never goes in.
  if (value.provider && value.provider !== providerType)
    throw new Error(`This profile is for ${providerType}; choose a ${providerType} model.`);
  const fields: Record<string, unknown> = {};
  for (const key of WIDE_FIELDS) if (value[key] !== undefined) fields[key] = value[key];
  const entry: ProfileModelEntry = { ...modelFields(value), provider: providerType } as never;
  for (const key of ["model", "modeId", "thinkingOptionId"] as const) {
    if (entry[key] === "") delete entry[key];
  }
  const profile = withProfileModels(
    { ...fields, id, name: value.name, provider: providerType } as AgentProfile,
    [entry],
  );
  return {
    id,
    library: {
      ...library,
      profiles: [...library.profiles, profile],
      defaultProfileId: library.defaultProfileId ?? id,
    },
  };
}

/**
 * Removes a profile. Deleting the default makes the first remaining profile the default, or none
 * when it was the last. The coordinator still refuses a profile that an earlier id or a worker
 * setting uses, and says which.
 */
export function deleteProfile(library: ProfileLibrary, id: string): ProfileLibrary {
  if (!findProfile(library, id)) throw new Error(`Unknown profile ${id}.`);
  const profiles = library.profiles.filter((profile) => profile.id !== id);
  const defaultProfileId =
    library.defaultProfileId === id ? (profiles[0]?.id ?? null) : library.defaultProfileId;
  return { ...library, profiles, defaultProfileId };
}

export function makeDefault(library: ProfileLibrary, id: string): ProfileLibrary {
  if (!findProfile(library, id)) throw new Error(`Unknown profile ${id}.`);
  return { ...library, defaultProfileId: id };
}

/**
 * Why a model cannot be removed, or undefined when it can. A profile keeps at least one
 * model, and a shared profile keeps one from the provider its id names, because older
 * readers file it under that provider.
 */
export function removeModelBlocker(
  profile: AgentProfile,
  index: number,
  providerLabel?: string,
): string | undefined {
  const models = profileModels(profile);
  if (index < 0 || index >= models.length) return "There is no such model.";
  if (models.length === 1) return "A profile needs at least one model.";
  const type = sharedProfileType(profile.id);
  if (type === undefined || models[index]?.provider !== type) return undefined;
  const others = models.filter((entry, at) => at !== index && entry.provider === type);
  // KNOWN-LIMITATION(profile-provider-fixed-by-id): the last model from the provider in a
  // profile's id cannot be removed; accepted because ids stay unchanged for older readers;
  // to close: record such a move as an alias once older readers are retired.
  return others.length === 0
    ? `This profile was made for ${providerLabel ?? type}, so it keeps at least one ${providerLabel ?? type} model.`
    : undefined;
}

export function removeModel(profile: AgentProfile, index: number): AgentProfile {
  const blocker = removeModelBlocker(profile, index);
  if (blocker) throw new Error(blocker);
  return withProfileModels(
    profile,
    profileModels(profile).filter((_, at) => at !== index),
  );
}

export function moveModel(profile: AgentProfile, from: number, to: number): AgentProfile {
  const models = [...profileModels(profile)];
  if (from < 0 || from >= models.length || to < 0 || to >= models.length) return profile;
  if (from === to) return profile;
  const [moved] = models.splice(from, 1);
  models.splice(to, 0, moved!);
  return withProfileModels(profile, models);
}

export function addModel(profile: AgentProfile, entry: ProfileModelEntry): AgentProfile {
  return withProfileModels(profile, [...profileModels(profile), { ...entry }]);
}

/** The first model of another profile, as a new entry to add: "copy it from a profile". */
export function modelFromProfile(source: AgentProfile): ProfileModelEntry {
  const [first] = profileModels(source);
  return { ...first! };
}

/**
 * Changes one model's fields. Changing its provider or model clears the permission and
 * speed choices, because their option ids differ between providers and models.
 */
export function updateModel(
  profile: AgentProfile,
  index: number,
  patch: Partial<ProfileModelEntry>,
): AgentProfile {
  const models = [...profileModels(profile)];
  const current = models[index];
  if (!current) throw new Error("There is no such model.");
  const changesTarget =
    (patch.provider !== undefined && patch.provider !== current.provider) ||
    (patch.model !== undefined && patch.model !== current.model);
  const base: ProfileModelEntry = changesTarget
    ? { provider: current.provider, ...(current.model ? { model: current.model } : {}) }
    : { ...current };
  const next: ProfileModelEntry = { ...base, ...patch };
  for (const key of ["model", "modeId", "thinkingOptionId"] as const) {
    if (next[key] === "") delete next[key];
  }
  models[index] = next;
  return withProfileModels(profile, models);
}

/** The fields that belong to the whole profile, as today. */
export type ProfileWideFields = Pick<
  AgentProfile,
  | "name"
  | "nickname"
  | "icon"
  | "color"
  | "instructions"
  | "notes"
  | "skillPolicy"
  | "workerProfileId"
  | "workerProfileIds"
  | "workerAccount"
  | "maxWorkers"
  | "uncappedWorkers"
  | "excludedEnvironments"
>;

export function updateProfileFields(
  profile: AgentProfile,
  fields: Partial<ProfileWideFields>,
): AgentProfile {
  const next: AgentProfile = { ...profile, ...fields };
  if (fields.name !== undefined && !fields.name.trim()) throw new Error("A profile needs a name.");
  for (const key of Object.keys(fields) as (keyof ProfileWideFields)[]) {
    if (fields[key] === undefined) delete next[key];
  }
  return next;
}

/** "Fable 5.2 · High" for the model chip; the model id when no label is known. */
export function modelChipLabel(
  entry: ProfileModelEntry,
  labels: { model?: string; speed?: string } = {},
): string {
  const model = labels.model ?? entry.model ?? "Account's current model";
  const speed = labels.speed ?? entry.thinkingOptionId;
  return speed ? `${model} · ${speed}` : model;
}

const TYPE_LABELS: Record<string, string> = { claude: "Claude", codex: "Codex" };

export interface AddModelChoice {
  /** What the new entry stores: a provider type, or a gateway's own account id. */
  provider: string;
  label: string;
}

/**
 * "Add a model" choices. A model from an ordinary account names its provider TYPE, so the owner's
 * account order decides which account runs it. A model gateway is only ever used when a profile
 * names it, so a gateway choice names that gateway's own account.
 */
export function addModelChoices(
  entries: readonly { provider: string; label?: string; enabled?: boolean; status?: string }[],
  typeOf: (provider: string) => string,
  isGateway: (provider: string) => boolean,
): AddModelChoice[] {
  const choices: AddModelChoice[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.enabled === false || entry.status === "unavailable") continue;
    const gateway = isGateway(entry.provider);
    const provider = gateway ? entry.provider : typeOf(entry.provider);
    if (seen.has(provider)) continue;
    seen.add(provider);
    const name = gateway ? (entry.label ?? entry.provider) : (TYPE_LABELS[provider] ?? provider);
    choices.push({ provider, label: `New ${name} model` });
  }
  return choices;
}

/** Which part of a profile the reused profile page is editing. */
export type SubEditorTarget = { kind: "details" } | { kind: "model"; index: number } | null;

export const WIDE_FIELDS = [
  "name",
  "nickname",
  "icon",
  "color",
  "notes",
  "instructions",
  "skillPolicy",
  "workerProfileId",
  "workerProfileIds",
  "workerAccount",
  "maxWorkers",
  "uncappedWorkers",
  "excludedEnvironments",
] as const satisfies readonly (keyof ProfileWideFields)[];

export function modelFields(value: AgentProfileValue): Partial<ProfileModelEntry> {
  return {
    provider: value.provider,
    model: value.model ?? "",
    modeId: value.modeId ?? "",
    thinkingOptionId: value.thinkingOptionId ?? "",
    ...(value.featureValues ? { featureValues: value.featureValues } : {}),
  };
}

/**
 * What a save from the reused profile page changes. "Edit details" changes only the
 * profile-wide fields the owner changed, never a model and never an account id; a model's page
 * changes that model.
 */
export function applySubEditorSave(
  profile: AgentProfile,
  target: SubEditorTarget,
  index: number,
  value: AgentProfileValue,
): AgentProfile {
  if (target?.kind === "details") {
    // Only what the owner changed on the page: a field left as it was keeps what it had, and one
    // that was absent (inheriting a default) is not pinned to the page's default. A cleared field
    // differs from the start, so it is written (and removed).
    const start: Partial<AgentProfileValue> = unchangedSubmitValue(profile) ?? {};
    const fields: Record<string, unknown> = {};
    for (const key of WIDE_FIELDS) {
      if (JSON.stringify(value[key]) !== JSON.stringify(start[key])) fields[key] = value[key];
    }
    if (Object.keys(fields).length === 0) return profile;
    return updateProfileFields(profile, fields as Partial<ProfileWideFields>);
  }
  return updateModel(profile, index, modelFields(value));
}
