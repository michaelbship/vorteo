import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentProfile, ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import type {
  ProfileDeleteImpact,
  ProfileDefaultChange,
} from "@getpaseo/protocol/execution-installation";
import { resolveProfileReference } from "@getpaseo/protocol/profile-library-migration";
import {
  canonicalProfileId,
  sharedProfileId,
  type ProviderDefaults,
} from "@getpaseo/protocol/provider-preferences";
import { ProfileSaveRefused } from "./merge.js";
import type { ProfileSharingState } from "./service.js";

// Cache acknowledgements and environment revisions can change without an owner edit.
export function profileDigest(state: ProfileSharingState, library: ProfileLibrary): string {
  const bindings = Object.entries(state.sources)
    .sort(([a], [b]) => {
      if (a === b) return 0;
      return a < b ? -1 : 1;
    })
    .map(([id, { projection }]) => ({
      id,
      legacy: projection?.legacyProfiles,
      accounts: projection?.workflowWorkerBindings,
      aliases: projection?.workflowAliases,
    }));
  const data = { providers: state.providers, bindings, library };
  // Schema parsing can reorder keys when a receipt is read after a restart.
  return createHash("sha256")
    .update(
      JSON.stringify(data, (_key, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, value[key]]),
            )
          : value,
      ),
    )
    .digest("hex");
}

function profileName({ id, name }: AgentProfile) {
  return { id, name };
}

function member(library: ProfileLibrary, ref: string) {
  const resolved = resolveProfileReference(library, ref);
  if (!resolved)
    throw new ProfileSaveRefused(
      "Resolve the unknown helper reference before deleting this profile.",
    );
  return resolved;
}

function members(settings: ProviderDefaults, library: ProfileLibrary) {
  return (
    settings.workerProfileIds ?? (settings.workerProfileId ? [settings.workerProfileId] : [])
  ).map((id) => member(library, id));
}

function unlink(
  settings: ProviderDefaults,
  target: string,
  library: ProfileLibrary,
  inheritedAccount?: string,
) {
  const refs = settings.workerProfileIds;
  const remaining = refs?.filter((ref) => member(library, ref).id !== target);
  const single = settings.workerProfileId;
  const removeSingle = single && member(library, single).id === target;
  if (!removeSingle && remaining?.length === refs?.length) return false;
  // Absence may inherit a preset or lift the fence. [] is the explicit denial.
  settings.workerProfileIds = remaining ?? [];
  settings.workerProfileId = remaining?.[0] ?? "";
  if (inheritedAccount) settings.workerAccount = "";
  else delete settings.workerAccount;
  return true;
}

function cleanBindings(next: ProfileSharingState, removed: Set<string>) {
  for (const { projection } of Object.values(next.sources)) {
    if (!projection) continue;
    // Account-qualified references have local account names. Their owning workflow,
    // rather than the account spelling, identifies the single link being retired.
    for (const [type, bindings] of Object.entries(projection.workflowWorkerBindings ?? {})) {
      for (const id of Object.keys(bindings)) {
        const owner = canonicalProfileId(sharedProfileId(type, id), projection, {});
        if (removed.has(owner)) delete bindings[id];
      }
    }
    for (const [id, binding] of Object.entries(projection.legacyProfiles)) {
      if (removed.has(canonicalProfileId(id, projection, {}))) delete binding.workerProfileId;
    }
    projection.providers = structuredClone(next.providers);
  }
}

function unlinkGroup(input: {
  type: string;
  group: ProfileSharingState["providers"][string];
  library: ProfileLibrary;
  target: string;
  removed: Set<string>;
  impact: Omit<ProfileDeleteImpact, "confirmation">;
}) {
  const { type, group, library, target, removed, impact } = input;
  const defaults = structuredClone(group.defaults);
  if (unlink(group.defaults, target, library)) impact.providerDefaults.push(type);
  group.workflows = group.workflows.filter((item) => sharedProfileId(type, item.id) !== target);
  for (const workflow of group.workflows) {
    const id = sharedProfileId(type, workflow.id);
    const before = { ...defaults, ...workflow };
    const previous = members(before, library);
    const remaining = previous.filter((item) => item.id !== target);
    const changed = previous.length !== remaining.length;
    const oldSingle = before.workerProfileId;
    if (oldSingle && member(library, oldSingle).id === target) removed.add(id);
    // An inherited array may coexist with an explicit legacy mirror. Keep all
    // surviving choices even when the mirror names the deleted member.
    if (changed || removed.has(id)) {
      if (before.workerProfileIds !== undefined)
        workflow.workerProfileIds = before.workerProfileIds;
      if (oldSingle !== undefined) workflow.workerProfileId = oldSingle;
      unlink(workflow, target, library, group.defaults.workerAccount);
      impact.affected.push({ id, name: workflow.name, remaining: remaining.map(profileName) });
    }
    const after = { ...group.defaults, ...workflow };
    if (
      !isDeepStrictEqual(members(after, library), remaining) ||
      (!changed &&
        !removed.has(id) &&
        (before.workerAccount !== after.workerAccount ||
          before.workerProfileId !== after.workerProfileId ||
          !isDeepStrictEqual(before.workerProfileIds, after.workerProfileIds)))
    ) {
      throw new ProfileSaveRefused(
        `Deleting this profile would change another restriction on ${workflow.name}.`,
      );
    }
  }
}

function updateDefault(
  group: ProfileSharingState["providers"][string],
  type: string,
  target: string,
  selected: string | undefined,
) {
  if (group.defaultWorkflowId !== null && sharedProfileId(type, group.defaultWorkflowId) === target)
    group.defaultWorkflowId = group.workflows[0]?.id ?? null;
  if (!selected) return;
  const chosen = group.workflows.find((w) => sharedProfileId(type, w.id) === selected);
  if (chosen) group.defaultWorkflowId = chosen.id;
}

function changedDefaults(
  state: ProfileSharingState,
  next: ProfileSharingState,
  current: ProfileLibrary,
  library: ProfileLibrary,
  helperDefaults: string[],
): ProfileDefaultChange[] {
  const changes: ProfileDefaultChange[] = [];
  const name = (id: string | null) => (id === null ? null : profileName(member(current, id)));
  if (current.defaultProfileId !== library.defaultProfileId) {
    changes.push({
      kind: "installation",
      previous: name(current.defaultProfileId),
      replacement: name(library.defaultProfileId),
    });
  }
  for (const [provider, group] of Object.entries(next.providers)) {
    const previous = state.providers[provider].defaultWorkflowId;
    const replacement = group.defaultWorkflowId;
    if (previous !== replacement) {
      changes.push({
        kind: "provider",
        provider,
        previous: previous === null ? null : name(sharedProfileId(provider, previous)),
        replacement: replacement === null ? null : name(sharedProfileId(provider, replacement)),
      });
    }
  }
  for (const provider of helperDefaults) {
    changes.push({
      kind: "helpers",
      provider,
      previous: members(state.providers[provider].defaults, current).map(profileName),
      replacement: members(next.providers[provider].defaults, current).map(profileName),
    });
  }
  return changes;
}

export function planDeletion(
  state: ProfileSharingState,
  current: ProfileLibrary,
  profileId: string,
) {
  const target = current.profiles.find((p) => p.id === profileId);
  if (!target) throw new ProfileSaveRefused("This profile is no longer in the list.");
  if (target.legacyIds?.length || Object.values(current.aliases).includes(profileId))
    throw new ProfileSaveRefused(`Keep ${target.name}. An earlier profile ID still uses it.`);
  const library = structuredClone(current);
  library.profiles = library.profiles.filter((p) => p.id !== profileId);
  const installationChanged = library.defaultProfileId === profileId;
  if (installationChanged) library.defaultProfileId = library.profiles[0]?.id ?? null;
  const nextDefault = library.profiles.find((p) => p.id === library.defaultProfileId);
  const impact: Omit<ProfileDeleteImpact, "confirmation"> = {
    revision: state.revision,
    target: profileName(target),
    affected: [],
    providerDefaults: [],
    defaultChanged: false,
    nextDefault: nextDefault ? profileName(nextDefault) : null,
  };
  const next = structuredClone(state);
  const removed = new Set([profileId]);
  for (const [type, group] of Object.entries(next.providers)) {
    unlinkGroup({ type, group, library: current, target: profileId, removed, impact });
    updateDefault(group, type, profileId, installationChanged ? nextDefault?.id : undefined);
  }
  // Selecting the installation replacement may also change another provider's default.
  impact.defaultChanges = changedDefaults(state, next, current, library, impact.providerDefaults);
  impact.defaultChanged = impact.defaultChanges.length > 0;
  impact.outgoingHelpers = members(target, current).map(profileName);
  impact.requiresConfirmation =
    impact.defaultChanged || impact.affected.length > 0 || impact.outgoingHelpers.length > 0;
  cleanBindings(next, removed);
  return { next, library, impact };
}
