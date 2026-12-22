import {
  profileModels,
  type AgentProfile,
  type ProfileLibrary,
  type ProfileModelEntry,
} from "@getpaseo/protocol/agent-profile";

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

/** Older coordinators accept a library save only when no other profile needs this one. */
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
 * Why a model cannot be removed, or undefined when it can. Every profile keeps at least one
 * model; v2 shared profiles can move wholly off the provider named in their legacy id.
 */
export function removeModelBlocker(
  profile: AgentProfile,
  index: number,
  _providerLabel?: string,
): string | undefined {
  const models = profileModels(profile);
  if (index < 0 || index >= models.length) return "There is no such model.";
  if (models.length === 1) return "Keep at least one model.";
  return undefined;
}

/** Both the agent profile list and each model list use the same order rule. */
export function moveRow<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= items.length || to < 0 || to >= items.length) return items;
  const result = [...items];
  const [moving] = result.splice(from, 1);
  result.splice(to, 0, moving!);
  return result;
}

/** Only the fields exposed by the agent profile editor, never stored helper settings. */
export type ProfileWideFields = Pick<
  AgentProfile,
  | "name"
  | "nickname"
  | "icon"
  | "color"
  | "instructions"
  | "notes"
  | "skillPolicy"
  | "excludedEnvironments"
  | "nodeAccess"
  | "permissionLevel"
>;

/** "Fable 5.2 · High" for the model chip; the model id when no label is known. */
export function modelChipLabel(
  entry: ProfileModelEntry,
  labels: { model?: string; speed?: string } = {},
): string {
  const model = labels.model ?? entry.model ?? "Account's current model";
  const speed = labels.speed ?? entry.thinkingOptionId;
  return speed ? `${model} · ${speed}` : model;
}
