import {
  AgentProfileSchema,
  ProfileModelEntrySchema,
  profileModels,
  withProfileModels,
  type AgentProfile,
  type ProfileLibrary,
  type ProfileModelEntry,
} from "./agent-profile.js";
import {
  canonicalProfileId,
  isSharedWorkflowProfile,
  resolveProviderType,
  sharedProfileDefinitions,
  sharedProfileId,
  type ProviderAncestry,
  type SharedProviderPreferences,
} from "./provider-preferences.js";

export interface ProfileLibraryMigrationInput {
  /** Daemon-local version 1 profiles (`daemon.agentProfiles`). */
  agentProfiles?: readonly AgentProfile[];
  /** Per-provider workflow groups (`daemon.sharedProviderPreferences`). */
  sharedProviderPreferences?: SharedProviderPreferences;
  providers?: Readonly<Record<string, ProviderAncestry>>;
  /** Provider of the primary connection; breaks a tie between per-provider defaults. */
  primaryProvider?: string;
}

export type ProfileMigrationIssueReason =
  /** Two sources produced the same id; the first was kept. */
  | "duplicate-id"
  /** Another profile in the one list has the same name. */
  | "duplicate-name"
  /** A local profile that installation-managed preferences already hide from launches. */
  | "hidden-by-installation"
  /** An old account-bound id pinned a different model or effort than its workflow. */
  | "legacy-override-dropped"
  /** A worker reference names no profile in the list. */
  | "unresolved-worker"
  /** Several per-provider defaults existed and none was marked as the overall default. */
  | "default-chosen-by-order"
  /**
   * A writer of the per-provider groups merged this profile into another (an older coordinator
   * consolidating two identical workflows); its further models and id moved to that profile.
   */
  | "merged-into-alias";

export interface ProfileMigrationIssue {
  profileId: string;
  reason: ProfileMigrationIssueReason;
}

export interface ProfileLibraryMigrationResult {
  library: ProfileLibrary;
  issues: ProfileMigrationIssue[];
}

/**
 * Derives the installation-wide profile list from the version 1 stores without
 * changing them. Every profile keeps its id: shared workflows their canonical
 * `shared-profile/<type>/<workflow>` id, local profiles their own. Each becomes a
 * one-entry profile, so a profile that named no model still inherits one.
 */
export function migrateToProfileLibrary(
  input: ProfileLibraryMigrationInput,
): ProfileLibraryMigrationResult {
  const preferences = input.sharedProviderPreferences;
  const providers = input.providers ?? {};
  const issues: ProfileMigrationIssue[] = [];
  const aliases = preferences ? collectAliases(preferences, providers, issues) : {};

  const shared = preferences
    ? sharedProfileDefinitions(preferences, providers).map((profile) =>
        withoutGroupModel(profile, preferences),
      )
    : [];
  const local = (input.agentProfiles ?? []).filter((profile) => {
    if (preferences?.legacyProfiles[profile.id]) return false;
    if (preferences?.installation) {
      // KNOWN-LIMITATION(hidden-local-profiles): daemon-local profiles that installation-managed
      // preferences already hide from launches are not migrated; the coordinator builds the list
      // from the per-provider groups and never passes them here, so it does not report them
      // either; they stay in each environment's config.json and in the import backups under
      // shared-profiles/backups; a caller that passes them gets a `hidden-by-installation` issue
      // each; accepted because they cannot launch today either; to close: offer to import them
      // in the Settings editor.
      issues.push({ profileId: profile.id, reason: "hidden-by-installation" });
      return false;
    }
    return true;
  });

  const profiles: AgentProfile[] = [];
  const ids = new Set<string>();
  for (const source of [...shared, ...local]) {
    if (ids.has(source.id)) {
      issues.push({ profileId: source.id, reason: "duplicate-id" });
      continue;
    }
    ids.add(source.id);
    profiles.push(toVersion2(source, preferences, providers));
  }

  const defaultProfileId = chooseDefault({ shared, local, input, providers, issues });
  const legacyIdsByTarget = new Map<string, string[]>();
  for (const [from, to] of Object.entries(aliases)) {
    if (!ids.has(to) || ids.has(from)) continue;
    const legacyIds = legacyIdsByTarget.get(to) ?? [];
    legacyIds.push(from);
    legacyIdsByTarget.set(to, legacyIds);
  }

  // `profiles` holds fresh copies made by toVersion2, so marking them in place is safe.
  for (const profile of profiles) {
    if (profile.id === defaultProfileId) profile.isDefault = true;
    const legacyIds = legacyIdsByTarget.get(profile.id);
    if (legacyIds) profile.legacyIds = legacyIds;
  }
  const library: ProfileLibrary = {
    version: 2,
    defaultProfileId,
    aliases: Object.fromEntries(
      Object.entries(aliases).filter(([from, to]) => ids.has(to) && !ids.has(from)),
    ),
    profiles,
  };

  reportListIssues(library, providers, issues);
  return { library, issues };
}

/**
 * Finds the profile an id names: a current id, a recorded earlier id, or an
 * account-qualified `shared-workflow/<account>/<workflow>` reference from an
 * older client or thread.
 */
export function resolveProfileReference(
  library: ProfileLibrary,
  reference: string,
  providers: Readonly<Record<string, ProviderAncestry>> = {},
): AgentProfile | undefined {
  const byId = (id: string) => library.profiles.find((profile) => profile.id === id);
  const direct = byId(reference) ?? byId(library.aliases[reference] ?? "");
  if (direct) return direct;
  const parts = reference.split("/");
  if (parts.length !== 3 || !isSharedWorkflowProfile(reference)) return undefined;
  const account = decodeURIComponent(parts[1]);
  const workflowId = decodeURIComponent(parts[2]);
  const canonical = sharedProfileId(resolveProviderType(account, providers), workflowId);
  return byId(canonical) ?? byId(library.aliases[canonical] ?? "");
}

function reportListIssues(
  library: ProfileLibrary,
  providers: Readonly<Record<string, ProviderAncestry>>,
  issues: ProfileMigrationIssue[],
): void {
  for (const profile of library.profiles) {
    for (const worker of [
      ...(profile.workerProfileId ? [profile.workerProfileId] : []),
      ...(profile.workerProfileIds ?? []),
    ]) {
      if (!resolveProfileReference(library, worker, providers)) {
        issues.push({ profileId: profile.id, reason: "unresolved-worker" });
        break;
      }
    }
  }
  const names = new Map<string, number>();
  for (const profile of library.profiles) {
    names.set(profile.name, (names.get(profile.name) ?? 0) + 1);
  }
  for (const profile of library.profiles) {
    if ((names.get(profile.name) ?? 0) > 1) {
      issues.push({ profileId: profile.id, reason: "duplicate-name" });
    }
  }
}

/**
 * A workflow that names no model of its own inherits one: the list keeps it as a profile with no
 * model ("inherit"), not as one pinned to its group's default model. Launches still resolve the
 * group's default through the per-provider groups; routing reads the list and must see inherit.
 * The other launch fields (mode, reasoning, features) keep the group's values, which the profile
 * route applies from the list entry and which follow the group on every reconcile.
 */
function withoutGroupModel(
  profile: AgentProfile,
  preferences: SharedProviderPreferences,
): AgentProfile {
  const type = sharedProfileType(profile.id);
  const workflowId = profile.id.split("/")[2];
  if (type === undefined || workflowId === undefined) return profile;
  const own = preferences.providers[type]?.workflows.find(
    (workflow) => workflow.id === decodeURIComponent(workflowId),
  );
  if (!own || own.model?.trim()) return profile;
  const inherit = { ...profile };
  delete inherit.model;
  return inherit;
}

/** Provider-neutral scope segment for shared profiles not anchored to one legacy provider group. */
export const UNIVERSAL_PROFILE_PROVIDER_SCOPE = "any";

/** The provider type a `shared-profile/<type>/<workflow>` id names, or undefined. */
export function sharedProfileType(id: string): string | undefined {
  const parts = id.split("/");
  if (parts.length !== 3 || parts[0] !== "shared-profile") return undefined;
  return decodeURIComponent(parts[1]);
}

/**
 * Which of a profile's models older readers see: the per-provider groups file a profile under
 * the provider type in its id, so they see the first model of that type. Other profiles (local
 * daemon profiles) show their first model. -1 when no model has the id's type or the profile
 * uses the provider-neutral `any` scope.
 */
export function projectedModelIndex(profile: AgentProfile): number {
  const type = sharedProfileType(profile.id);
  if (type === undefined) return 0;
  if (type === UNIVERSAL_PROFILE_PROVIDER_SCOPE) return -1;
  return profileModels(profile).findIndex((entry) => entry.provider === type);
}

/**
 * True when a shared profile lives only in the version 2 profile library and cannot be
 * represented in legacy per-provider workflow groups (either because it uses the provider-neutral
 * `any` scope, such as a gateway-only profile, or because its models moved wholly off the
 * provider type encoded in its id).
 */
export function isLibraryOnlyProfile(profile: AgentProfile): boolean {
  const type = sharedProfileType(profile.id);
  if (type === undefined) return false;
  return type === UNIVERSAL_PROFILE_PROVIDER_SCOPE || projectedModelIndex(profile) < 0;
}

function toVersion2(
  source: AgentProfile,
  preferences: SharedProviderPreferences | undefined,
  providers: Readonly<Record<string, ProviderAncestry>>,
): AgentProfile {
  const profile: AgentProfile = { ...source };
  delete profile.isDefault;
  if (preferences) {
    if (profile.workerProfileId) {
      profile.workerProfileId = canonicalProfileId(profile.workerProfileId, preferences, providers);
    }
    if (profile.workerProfileIds) {
      profile.workerProfileIds = profile.workerProfileIds.map((id) =>
        canonicalProfileId(id, preferences, providers),
      );
    }
  }
  return withProfileModels(profile, profileModels(source));
}

function collectAliases(
  preferences: SharedProviderPreferences,
  providers: Readonly<Record<string, ProviderAncestry>>,
  issues: ProfileMigrationIssue[],
): Record<string, string> {
  const aliases: Record<string, string> = {};
  for (const [type, renames] of Object.entries(preferences.workflowAliases ?? {})) {
    for (const from of Object.keys(renames)) {
      const id = sharedProfileId(type, from);
      aliases[id] = canonicalProfileId(id, preferences, providers);
    }
  }
  for (const [id, binding] of Object.entries(preferences.legacyProfiles)) {
    aliases[id] = canonicalProfileId(id, preferences, providers);
    const workflow = preferences.providers[binding.providerType]?.workflows.find(
      (entry) => entry.id === binding.workflowId,
    );
    const defaults = preferences.providers[binding.providerType]?.defaults;
    const model = workflow?.model ?? defaults?.model;
    const thinking = workflow?.thinkingOptionId ?? defaults?.thinkingOptionId;
    if (
      (binding.model !== undefined && (binding.model ?? undefined) !== model) ||
      (binding.thinkingOptionId !== undefined &&
        (binding.thinkingOptionId ?? undefined) !== thinking)
    ) {
      // KNOWN-LIMITATION(legacy-override-dropped): an old account-bound id that pinned its own
      // model or effort resolves to its workflow's model; accepted because no such binding was found
      // on the installations reviewed and the case is reported by id: the coordinator logs it once and
      // keeps it in shared-profiles/migration-issues/ when it first creates the list; to close:
      // carry the override as a separate profile if one ever appears.
      issues.push({ profileId: id, reason: "legacy-override-dropped" });
    }
  }
  return aliases;
}

function chooseDefault(input: {
  shared: readonly AgentProfile[];
  local: readonly AgentProfile[];
  input: ProfileLibraryMigrationInput;
  providers: Readonly<Record<string, ProviderAncestry>>;
  issues: ProfileMigrationIssue[];
}): string | null {
  const groupDefaults = input.shared.filter((profile) => profile.isDefault);
  const localDefaults = input.local.filter((profile) => profile.isDefault);
  const typeOf = (provider: string) => resolveProviderType(provider, input.providers);
  const explicitProvider =
    input.input.sharedProviderPreferences?.defaultProvider ?? input.input.primaryProvider;
  if (explicitProvider) {
    const type = typeOf(explicitProvider);
    const match = groupDefaults.find((profile) => profile.provider === type);
    if (match) return match.id;
  }
  // KNOWN-LIMITATION(default-by-list-order): with several per-provider defaults and no overall
  // one, the stored order of the groups decides; accepted because the owner confirmed the result
  // in review, and the choice is reported as `default-chosen-by-order`
  // (logged once and kept in shared-profiles/migration-issues/ when the coordinator first creates
  // the list); to close: ask the owner the first time the list is created.
  const candidates = [...localDefaults, ...groupDefaults];
  const chosen = candidates[0] ?? input.shared[0] ?? input.local[0];
  if (!chosen) return null;
  if (candidates.length > 1) {
    input.issues.push({ profileId: chosen.id, reason: "default-chosen-by-order" });
  }
  return chosen.id;
}

/**
 * The stored default, unless an older writer changed it: they see the overall default only as
 * the `defaultWorkflowId` of its provider type's group, which a list save keeps equal to it.
 * A group default that names another profile was set by such a writer, so it wins.
 */
function keptDefault(
  stored: ProfileLibrary,
  ids: ReadonlySet<string>,
  preferences: SharedProviderPreferences | undefined,
): string | null {
  const id = stored.defaultProfileId;
  if (!id || !ids.has(id)) return null;
  const storedDefault = stored.profiles.find((profile) => profile.id === id);
  if (storedDefault && isLibraryOnlyProfile(storedDefault)) return id;
  const type = sharedProfileType(id);
  const groupDefault = type === undefined ? null : preferences?.providers[type]?.defaultWorkflowId;
  if (type === undefined || !groupDefault) return id;
  const adopted = sharedProfileId(type, groupDefault);
  return ids.has(adopted) ? adopted : id;
}

/**
 * Brings a stored library up to date with the per-provider groups, which older daemons,
 * apps and coordinators still read and write. Those writers see each profile as its first
 * model only, so their edits win for everything they can see: the profile-level fields,
 * the first model, and the overall default as their group default. The library keeps what
 * they cannot see: further models, its order, earlier ids, and library-only profiles
 * (provider-neutral `any` profiles or profiles whose models moved wholly off their id's
 * original provider). A projected profile they deleted is dropped; one they added is
 * appended. With nothing stored this is the first migration.
 */
export function reconcileProfileLibrary(
  stored: ProfileLibrary | null | undefined,
  input: ProfileLibraryMigrationInput,
): ProfileLibraryMigrationResult {
  const migrated = migrateToProfileLibrary(input);
  if (!stored) return migrated;
  const current = new Map(migrated.library.profiles.map((profile) => [profile.id, profile]));
  const kept = stored.profiles.filter(
    (profile) => current.has(profile.id) || isLibraryOnlyProfile(profile),
  );
  const keptIds = new Set(kept.map((profile) => profile.id));
  const issues = [...migrated.issues];
  const profiles = [
    ...kept.map((previous) => {
      const visible = current.get(previous.id);
      if (!visible) {
        const preserved = structuredClone(previous);
        delete preserved.isDefault;
        return preserved;
      }
      // KNOWN-LIMITATION(older-app-edits-win): an older app's save replaces every field it can
      // see, including the model older readers launch, even if the list changed it meanwhile;
      // accepted because that save is the owner's latest intent and revisions make a concurrent
      // newer save conflict; to close: retire the per-provider editors after the COMPAT window.
      const models = placeVisibleModel(profileModels(previous), projectedModelIndex(previous), {
        ...unknownFields(profileModels(previous)[projectedModelIndex(previous)], ENTRY_KEYS),
        ...profileModels(visible)[0],
      });
      const merged = withProfileModels(
        { ...unknownFields(previous, PROFILE_KEYS), ...visible },
        models,
      );
      const legacyIds = [...new Set([...(previous.legacyIds ?? []), ...(visible.legacyIds ?? [])])];
      delete merged.isDefault;
      delete merged.legacyIds;
      if (legacyIds.length > 0) merged.legacyIds = legacyIds;
      return merged;
    }),
    ...migrated.library.profiles.filter((profile) => !keptIds.has(profile.id)),
  ];
  carryAliasedProfiles(stored, profiles, migrated.library.aliases, issues);
  const ids = new Set(profiles.map((profile) => profile.id));
  const defaultProfileId =
    keptDefault(stored, ids, input.sharedProviderPreferences) ?? migrated.library.defaultProfileId;
  for (const profile of profiles) {
    delete profile.isDefault;
    if (profile.id === defaultProfileId) profile.isDefault = true;
  }
  // An earlier id whose target was merged into another profile follows it to that profile.
  const survivor = (id: string): string => {
    const seen = new Set<string>();
    let target = id;
    while (!ids.has(target) && migrated.library.aliases[target] && !seen.has(target)) {
      seen.add(target);
      target = migrated.library.aliases[target];
    }
    return target;
  };
  const rawAliases = input.sharedProviderPreferences
    ? collectAliases(input.sharedProviderPreferences, input.providers ?? {}, [])
    : {};
  const aliases = Object.fromEntries(
    Object.entries({ ...stored.aliases, ...rawAliases, ...migrated.library.aliases })
      .map(([from, to]) => [from, survivor(to)] as const)
      .filter(([from, to]) => ids.has(to) && !ids.has(from)),
  );
  return {
    library: { ...stored, version: 2, profiles, defaultProfileId, aliases },
    // A stored default was already settled, so list order no longer decides it.
    issues: issues.filter(
      (issue) =>
        issue.reason !== "default-chosen-by-order" || defaultProfileId !== stored.defaultProfileId,
    ),
  };
}

/** Keys this build stores on a profile or model entry; any other key is a later build's. */
const PROFILE_KEYS = new Set(Object.keys(AgentProfileSchema.shape));
const ENTRY_KEYS = new Set(Object.keys(ProfileModelEntrySchema.shape));

/** The fields of a stored object this build does not know, kept so a rollback loses nothing. */
function unknownFields<T extends object>(
  value: T | undefined,
  known: ReadonlySet<string>,
): Partial<T> {
  if (!value) return {};
  return Object.fromEntries(Object.entries(value).filter(([key]) => !known.has(key))) as Partial<T>;
}

const entryKey = (entry: ProfileModelEntry) => `${entry.provider}\u0000${entry.model ?? ""}`;

/**
 * Puts the model older writers see into its slot. When that model is already elsewhere in the
 * profile, the model the slot held takes its place: the older edit's settings win for that
 * model, no model is listed twice, and none is lost. Without a slot it goes first.
 */
function placeVisibleModel(
  stored: readonly ProfileModelEntry[],
  index: number,
  visible: ProfileModelEntry,
): ProfileModelEntry[] {
  const models = [...stored];
  if (index < 0) return dedupeModels([visible, ...models]);
  const elsewhere = models.findIndex(
    (entry, position) => position !== index && entryKey(entry) === entryKey(visible),
  );
  if (elsewhere >= 0) models[elsewhere] = models[index];
  models[index] = visible;
  return dedupeModels(models);
}

/** Keeps the first entry for each provider and model, repairing a list stored with doubles. */
function dedupeModels(models: readonly ProfileModelEntry[]): ProfileModelEntry[] {
  const seen = new Set<string>();
  return models.filter((entry) => {
    const key = entryKey(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * A stored profile whose id the groups now alias to another kept profile was merged into it by
 * a writer of the groups. Its further models and its ids move to that profile instead of being
 * dropped, and the merge is reported.
 */
function carryAliasedProfiles(
  stored: ProfileLibrary,
  profiles: AgentProfile[],
  aliases: Readonly<Record<string, string>>,
  issues: ProfileMigrationIssue[],
): void {
  const ids = new Set(profiles.map((profile) => profile.id));
  for (const gone of stored.profiles) {
    if (ids.has(gone.id)) continue;
    const targetId = aliases[gone.id];
    const index = profiles.findIndex((profile) => profile.id === targetId);
    if (index < 0) continue;
    const target = profiles[index];
    const legacyIds = [
      ...new Set([...(target.legacyIds ?? []), gone.id, ...(gone.legacyIds ?? [])]),
    ];
    profiles[index] = {
      ...withProfileModels(
        target,
        dedupeModels([...profileModels(target), ...profileModels(gone)]),
      ),
      legacyIds,
    };
    issues.push({ profileId: gone.id, reason: "merged-into-alias" });
  }
}
