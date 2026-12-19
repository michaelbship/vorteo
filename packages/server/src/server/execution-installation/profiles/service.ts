import type {
  InstallationProfilesSnapshot,
  InstallationProfilesPatch,
  InstallationProfileLibraryPatch,
  ProfileSharingStatus,
} from "@getpaseo/protocol/execution-installation";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  ProviderPreferencesSchema,
  SharedProviderPreferencesSchema,
  type MutableDaemonConfig,
  type MutableDaemonConfigPatch,
} from "@getpaseo/protocol/messages";
import {
  importEnvironmentProfiles,
  consolidateProfileDefinitions,
  projectEnvironmentProfiles,
  prepareEnvironmentProfiles,
  canonicalizeWorkerReferences,
  shareWorkerAccountBindings,
} from "./migration.js";
import { ProfileSaveRefused, ProfileSharingConflict } from "./merge.js";
import { validateProviderPreferences } from "../../agent/provider-preferences/validation.js";
import {
  resolveProviderType,
  isSharedWorkflowProfile,
  sharedProfileId,
} from "@getpaseo/protocol/provider-preferences";
import type { SharedProviderPreferences } from "@getpaseo/protocol/messages";
import { ProfileLibrarySchema, type ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import {
  ProfileLibraryInvalid,
  ProfileListNotSaved,
  ProfileListUnavailable,
  ProfileSaveUnfinished,
  projectLibraryToProviders,
} from "./library.js";
import {
  isLibraryOnlyProfile,
  migrateToProfileLibrary,
  reconcileProfileLibrary,
  resolveProfileReference,
  type ProfileMigrationIssue,
} from "@getpaseo/protocol/profile-library-migration";

const ProvidersSchema = z.record(z.string(), ProviderPreferencesSchema);

function assertRetainedWorkflow(
  state: ProfileSharingState,
  type: string,
  id: string,
  reference: string,
  library?: ProfileLibrary | null,
): void {
  if (state.providers[type]?.workflows.some((workflow) => workflow.id === id)) return;
  if (library && resolveProfileReference(library, sharedProfileId(type, id))) return;
  throw new ProfileSaveRefused(`Keep the ${type} profile "${id}": ${reference} still uses it.`);
}

function assertWorkerReference(
  state: ProfileSharingState,
  reference: string | undefined,
  owner: string,
  library?: ProfileLibrary | null,
): void {
  if (!reference) return;
  if (library && resolveProfileReference(library, reference)) return;
  const parts = reference.split("/");
  if (parts.length !== 3 || !isSharedWorkflowProfile(reference)) return;
  let type: string;
  let id: string;
  try {
    type = decodeURIComponent(parts[1]);
    id = decodeURIComponent(parts[2]);
  } catch {
    return;
  }
  assertRetainedWorkflow(state, type, id, owner, library);
}

/**
 * Strips legacy-binding entries whose target workflow moved to library-only before pushing
 * the legacy `SharedProviderPreferences` projection to a daemon's `config.json`. The
 * coordinator keeps the full bindings in `source.projection` so `profileLibrary(serverId)`
 * preserves every earlier alias and deletion checks stay enforced.
 */
function legacyProjectionForDaemon(target: SharedProviderPreferences): SharedProviderPreferences {
  const hasWorkflow = (type: string, workflowId: string) =>
    Boolean(target.providers[type]?.workflows.some((workflow) => workflow.id === workflowId));
  const legacyProfiles = Object.fromEntries(
    Object.entries(target.legacyProfiles).filter(([, binding]) =>
      hasWorkflow(binding.providerType, binding.workflowId),
    ),
  );
  let workflowAliases: SharedProviderPreferences["workflowAliases"];
  if (target.workflowAliases) {
    const kept: Record<string, Record<string, string>> = {};
    for (const [type, aliases] of Object.entries(target.workflowAliases)) {
      const filtered = Object.fromEntries(
        Object.entries(aliases).filter(([, workflowId]) => hasWorkflow(type, workflowId)),
      );
      if (Object.keys(filtered).length > 0) kept[type] = filtered;
    }
    if (Object.keys(kept).length > 0) workflowAliases = kept;
  }
  const outgoing: SharedProviderPreferences = {
    ...structuredClone(target),
    legacyProfiles,
  };
  if (workflowAliases) outgoing.workflowAliases = workflowAliases;
  else delete outgoing.workflowAliases;
  return outgoing;
}

/**
 * Refuses a list save whose projection the synchronization pass would merge: two workflows of
 * one provider that differ only in id. The pass would alias the second to the first and the
 * list would lose it, with its further models. Only profiles this save changed are refused, so
 * an unrelated save never fails on such a pair.
 */
function assertNoConsolidation(
  library: ProfileLibrary,
  previous: ProfileSharingState["providers"],
  next: ProfileSharingState["providers"],
): void {
  const merged = consolidateProfileDefinitions({
    version: 1,
    revision: 0,
    providers: next,
    legacyProfiles: {},
  });
  for (const [type, aliases] of Object.entries(merged.workflowAliases ?? {})) {
    const workflows = next[type]?.workflows ?? [];
    const changed = (id: string) =>
      !isDeepStrictEqual(
        workflows.find((workflow) => workflow.id === id),
        previous[type]?.workflows.find((workflow) => workflow.id === id),
      );
    for (const [from, to] of Object.entries(aliases)) {
      if (!workflows.some((workflow) => workflow.id === from)) continue;
      if (!changed(from) && !changed(to)) continue;
      const profileId = sharedProfileId(type, from);
      const name = library.profiles.find((profile) => profile.id === profileId)?.name ?? from;
      throw new ProfileLibraryInvalid(
        profileId,
        `Another ${type} profile has the same name and settings as ${name}. Give it another name.`,
      );
    }
  }
}

const SourceSchema = z.object({
  projection: SharedProviderPreferencesSchema.optional(),
  base: ProvidersSchema,
  workflowIds: z.record(z.string(), z.record(z.string(), z.string())),
  error: z.string().nullable(),
  conflicts: z.array(z.string()),
  conflictValues: z.array(
    z.object({ field: z.string(), sharedValue: z.string(), environmentValue: z.string() }),
  ),
  conflictRevision: z.number().int().nonnegative().nullable(),
  retainedWorkflows: z.record(z.string(), z.array(z.string())),
});
export const ProfileSharingStateSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().positive(),
  providers: ProvidersSchema,
  sources: z.record(z.string(), SourceSchema),
  provisionedProviders: z.array(z.string()).default([]),
});
export type ProfileSharingState = z.infer<typeof ProfileSharingStateSchema>;

export interface ProfileEnvironment {
  serverId: string;
  kind: "host" | "container";
  readyProviders?: string[];
  workerAccounts?: boolean;
  workerTeams?: boolean;
  uncappedManagedWorkers?: boolean;
  read(): Promise<MutableDaemonConfig>;
  patch(patch: MutableDaemonConfigPatch): Promise<MutableDaemonConfig>;
}
export interface ProfileSharingJournal {
  read(): ProfileSharingState | null;
  write(state: ProfileSharingState): void;
  backup(
    configs: Record<
      string,
      Pick<MutableDaemonConfig, "agentProfiles" | "sharedProviderPreferences">
    >,
  ): void;
  /**
   * COMPAT(profileLibrary): added 2026-12-09. The version 2 list lives in its own file, so an
   * older coordinator never reads or drops it; the groups above stay the legacy projection.
   */
  readLibrary?(): ProfileLibrary | null;
  writeLibrary?(library: ProfileLibrary): void;
  /**
   * A list save in flight, written before the groups. The coordinator adopts it at start only
   * when the stored groups are the ones it wrote; otherwise the committed list stays.
   */
  readPendingLibrary?(): PendingProfileLibrary | null;
  writePendingLibrary?(pending: PendingProfileLibrary): void;
  clearPendingLibrary?(): void;
  /** Keeps, once, what the first migration to the list could not carry over. */
  writeMigrationIssues?(record: ProfileMigrationRecord): void;
}

export const PendingProfileLibrarySchema = z.object({
  version: z.literal(1),
  /** The revision the groups get when this save is committed. */
  revision: z.number().int().positive(),
  /** The groups this save writes, so a later edit at the same revision is not mistaken for it. */
  providers: ProvidersSchema,
  library: ProfileLibrarySchema,
  /**
   * The last confirmed state before this save, kept on disk until the save's outcome is read
   * back from both files. Absent in records written before 2026-12-13.
   */
  previous: z
    .object({
      revision: z.number().int().positive(),
      providers: ProvidersSchema,
      library: ProfileLibrarySchema,
    })
    .optional(),
});
export type PendingProfileLibrary = z.infer<typeof PendingProfileLibrarySchema>;

export interface ProfileMigrationRecord {
  version: 1;
  createdAt: string;
  issues: ProfileMigrationIssue[];
}

/** Runs independently of browser sessions. Journal the shared edit before touching a replica. */
export class InstallationProfiles {
  private state: ProfileSharingState | null;
  private library: ProfileLibrary | null = null;
  /** Why the stored list could not be read at start; set for the life of this process. */
  private libraryUnavailable: string | null = null;
  /** The list in memory is newer than `library.json`; the next change or sync pass writes it. */
  private libraryWritePending = false;
  /**
   * A list save that could be neither finished nor undone: its list is only in the pending
   * record. Until it reaches `library.json`, no new save may run: it would overwrite the record
   * or make it stale.
   */
  private unfinishedSaveOutstanding = false;
  /** Why the last list write failed, for the refusal. */
  private lastLibraryWriteError = "";
  /** A list save handles its own failed list write; the log notice is for derived writes. */
  private listSaveInProgress = false;
  private notices: string[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly journal: ProfileSharingJournal,
    private readonly environments: ProfileEnvironment[],
    private readonly installationId: string,
  ) {
    this.state = journal.read();
    try {
      this.library = journal.readLibrary?.() ?? null;
    } catch (error) {
      // A list from a later build, or a damaged one, must survive a rollback untouched: start as
      // a coordinator that predates the list, and never write the file until a restart reads it.
      // KNOWN-LIMITATION(profile-list-unavailable-no-settings-notice): only the coordinator log
      // says the list is unavailable; the app shows the per-provider settings without saying
      // why; accepted because those settings work and a later build's list stays safe; to
      // close: carry the reason in the owner snapshot and show it in Settings.
      this.libraryUnavailable = error instanceof Error ? error.message : String(error);
      this.notices.push(
        `The shared profile list could not be read (${this.libraryUnavailable}). The file is kept as it is; profiles are served from the per-provider settings until Vorteo restarts with a readable list.`,
      );
    }
    if (this.libraryUnavailable === null) this.adoptPendingLibrary();
    this.refreshLibrary();
  }

  /**
   * A pending record at start is a save nobody was told succeeded. What `state.json` holds now
   * decides its list: the save's groups → the save's list; the previous groups → the previous
   * list; anything else (an older writer changed them) → `library.json`, reconciled with them.
   * The record is cleared only once `library.json` holds that list.
   */
  private adoptPendingLibrary(): void {
    const pending = this.readPendingRecord();
    if (!pending) return;
    this.library = this.listForPending(this.state, pending) ?? this.library;
    this.libraryWritePending = true;
    this.unfinishedSaveOutstanding = true;
  }

  private readPendingRecord(): PendingProfileLibrary | null {
    try {
      return this.journal.readPendingLibrary?.() ?? null;
    } catch {
      return null;
    }
  }

  /** The list a pending record stands for, given the groups on disk; null keeps library.json. */
  private listForPending(
    stored: ProfileSharingState | null,
    pending: PendingProfileLibrary,
  ): ProfileLibrary | null {
    const holds = (revision: number, providers: ProfileSharingState["providers"]) =>
      stored !== null &&
      stored.revision === revision &&
      isDeepStrictEqual(stored.providers, providers);
    if (holds(pending.revision, pending.providers)) return pending.library;
    if (pending.previous && holds(pending.previous.revision, pending.previous.providers))
      return pending.previous.library;
    // Groups another writer changed since: library.json is the base, reconciled with them.
    return null;
  }

  /**
   * Settles an unfinished save from what is on disk now, as at start: the list its record stands
   * for is written to `library.json`, and the record is cleared only once that write succeeds.
   */
  private recoverUnfinishedSave(): void {
    const pending = this.readPendingRecord();
    let stored: ProfileSharingState | null = null;
    try {
      stored = this.journal.read();
    } catch {
      return;
    }
    if (pending && stored) {
      this.state = stored;
      this.library = this.listForPending(stored, pending) ?? this.library;
    }
    this.libraryWritePending = true;
    this.refreshLibrary();
  }

  private clearPendingLibraryFile(): void {
    try {
      this.journal.clearPendingLibrary?.();
    } catch {
      // A stale pending file is ignored at the next start: its groups no longer match.
    }
  }

  /** Messages for the coordinator log, each returned once. */
  takeNotices(): string[] {
    return this.notices.splice(0);
  }

  /**
   * The installation-wide profile list for one environment, including the earlier ids its
   * daemon recorded. Only for daemons and clients that advertise `profileLibrary`.
   */
  profileLibrary(serverId: string): ProfileLibrary | undefined {
    if (this.libraryUnavailable !== null) return undefined;
    return reconcileProfileLibrary(this.library, {
      sharedProviderPreferences: this.admission(serverId),
    }).library;
  }

  /** The installation-wide list for owner clients that advertise `profileLibrary`. */
  ownerProfileLibrary(): ProfileLibrary | null {
    return structuredClone(this.library);
  }

  /**
   * Merge edits older writers made to the groups back into the stored list. Never throws: the
   * list is derived from the groups, which are already saved when this runs, so a failed write
   * keeps the reconciled list in memory, served at the committed revision, and retries later.
   */
  private refreshLibrary(): void {
    if (!this.state || this.libraryUnavailable !== null) return;
    const first = this.library === null;
    // Workflow aliases (from consolidation) let the list carry a merged profile's further
    // models to the profile it was merged into instead of dropping them.
    const workflowAliases: Record<string, Record<string, string>> = {};
    for (const source of Object.values(this.state.sources)) {
      for (const [type, aliases] of Object.entries(source.projection?.workflowAliases ?? {}))
        workflowAliases[type] = { ...workflowAliases[type], ...aliases };
    }
    const { library, issues } = reconcileProfileLibrary(this.library, {
      sharedProviderPreferences: {
        version: 1,
        revision: this.state.revision,
        providers: this.state.providers,
        legacyProfiles: {},
        ...(Object.keys(workflowAliases).length > 0 ? { workflowAliases } : {}),
      },
    });
    const changed = !isDeepStrictEqual(library, this.library);
    if (!changed && !this.libraryWritePending) return;
    this.library = library;
    this.writeLibraryFile(library);
    if (first) this.recordMigrationIssues(issues);
  }

  /** Writes `library.json`; on failure keeps the list in memory and marks the write pending. */
  private writeLibraryFile(library: ProfileLibrary): void {
    try {
      this.journal.writeLibrary?.(library);
      this.libraryWritePending = false;
      this.unfinishedSaveOutstanding = false;
      this.clearPendingLibraryFile();
    } catch (error) {
      this.lastLibraryWriteError = error instanceof Error ? error.message : String(error);
      if (!this.libraryWritePending && !this.listSaveInProgress)
        this.notices.push(
          `The shared profile list could not be written (${error instanceof Error ? error.message : String(error)}). Vorteo serves the list it holds and writes it again on the next profile change or synchronization pass.`,
        );
      this.libraryWritePending = true;
    }
  }

  /**
   * Before any write that changes the groups: an unfinished list save, whose list is only in its
   * pending record, is first written to `library.json`. If that fails, the new save is refused
   * before it writes anything, so the record stays the one copy of that save.
   */
  private assertNoUnfinishedSave(read: ProfileSharingState): void {
    if (!this.unfinishedSaveOutstanding) return;
    this.recoverUnfinishedSave();
    if (this.unfinishedSaveOutstanding) throw new ProfileListNotSaved(this.lastLibraryWriteError);
    // Recovery follows the disk; a save built on groups that have moved since is a conflict.
    if (
      !this.state ||
      this.state.revision !== read.revision ||
      !isDeepStrictEqual(this.state.providers, read.providers)
    )
      throw new ProfileSharingConflict(["revision"]);
  }

  /** Logs once, and keeps, what the first migration to the list could not carry over. */
  private recordMigrationIssues(issues: ProfileMigrationIssue[]): void {
    const state = this.state;
    if (!state) return;
    const all = [...issues];
    // Earlier account-bound ids live in each environment's projection, not in the groups.
    for (const source of Object.values(state.sources)) {
      if (!source.projection) continue;
      const { issues: found } = migrateToProfileLibrary({
        sharedProviderPreferences: { ...source.projection, providers: state.providers },
      });
      for (const issue of found) {
        if (
          issue.reason === "legacy-override-dropped" &&
          !all.some((seen) => isDeepStrictEqual(seen, issue))
        )
          all.push(issue);
      }
    }
    let kept = "kept in shared-profiles/migration-issues/";
    try {
      this.journal.writeMigrationIssues?.({
        version: 1,
        createdAt: new Date().toISOString(),
        issues: all,
      });
    } catch (error) {
      kept = `not kept (${error instanceof Error ? error.message : String(error)})`;
    }
    if (all.length === 0) return;
    this.notices.push(
      `The shared profile list was created from the per-provider settings. Review: ${all
        .map((issue) => `${issue.profileId} (${issue.reason})`)
        .join(", ")}. The list is ${kept}.`,
    );
  }

  inspect(): ProfileSharingState | null {
    return structuredClone(this.state);
  }

  status(): ProfileSharingStatus | null {
    if (!this.state) return null;
    const sources: ProfileSharingStatus["sources"] = {};
    for (const [serverId, source] of Object.entries(this.state.sources)) {
      sources[serverId] = {
        error: source.error,
        conflicts: source.conflicts,
        conflictValues: source.conflictValues,
      };
    }
    return structuredClone({ version: this.state.version, revision: this.state.revision, sources });
  }

  synchronize(): Promise<void> {
    const operation = this.queue.then(() => this.reconcile());
    this.queue = operation.catch(() => undefined);
    return operation;
  }

  resolve(input: {
    serverId: string;
    expectedRevision: number;
    choice: "shared" | "environment";
  }): Promise<void> {
    const operation = this.queue.then(() => this.resolveConflict(input));
    this.queue = operation.catch(() => undefined);
    return operation;
  }

  /** Legacy Dev containers are retired and never block Host-only profile capabilities. */
  private capabilityEnvironments(): readonly ProfileEnvironment[] {
    const hosts = this.environments.filter((environment) => environment.kind !== "container");
    return hosts.length > 0 ? hosts : this.environments;
  }

  snapshot(): InstallationProfilesSnapshot | null {
    const status = this.status();
    if (
      !status ||
      !this.state ||
      Object.values(this.state.sources).some((source) => !source.projection)
    )
      return null;
    const capabilityTargets = this.capabilityEnvironments();
    return {
      ...status,
      providers: structuredClone(this.state.providers),
      workerTeams: capabilityTargets.every((environment) => environment.workerTeams === true),
      workerAccounts: capabilityTargets.every((environment) => environment.workerAccounts === true),
      uncappedManagedWorkers: capabilityTargets.every(
        (environment) => environment.uncappedManagedWorkers === true,
      ),
    };
  }

  patch(input: InstallationProfilesPatch): Promise<InstallationProfilesSnapshot> {
    const operation = this.queue.then(() => this.patchCanonical(input));
    this.queue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private patchCanonical(input: InstallationProfilesPatch): InstallationProfilesSnapshot {
    const state = this.state;
    if (!this.snapshot() || !state || state.revision !== input.expectedRevision)
      throw new ProfileSharingConflict(["revision"]);
    const libraryOnly: ProfileLibrary | null = this.library
      ? {
          ...this.library,
          profiles: this.library.profiles.filter(isLibraryOnlyProfile),
        }
      : null;
    const next = this.validatedProviders(state, input.providers, libraryOnly);
    if (!isDeepStrictEqual(state.providers, next.providers)) {
      this.assertNoUnfinishedSave(state);
      this.commit(next);
    }
    const saved = this.snapshot();
    if (!saved) throw new Error("Missing installation profiles");
    return saved;
  }

  /**
   * COMPAT(profileLibrary): added 2026-12-09. Saves the version 2 list from a client that
   * advertises it. The per-provider groups are rewritten from the list in the same revision,
   * so an older client that saved in between makes this save conflict instead of being lost.
   */
  patchLibrary(input: InstallationProfileLibraryPatch): Promise<InstallationProfilesSnapshot> {
    const operation = this.queue.then(() => this.patchLibraryCanonical(input));
    this.queue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private patchLibraryCanonical(
    input: InstallationProfileLibraryPatch,
  ): InstallationProfilesSnapshot {
    if (this.libraryUnavailable !== null) throw new ProfileListUnavailable();
    const state = this.state;
    if (!this.snapshot() || !state || state.revision !== input.expectedRevision)
      throw new ProfileSharingConflict(["revision"]);
    const submitted = ProfileLibrarySchema.parse(input.library);
    const next = this.validatedProviders(
      state,
      projectLibraryToProviders(submitted, state.providers),
      submitted,
    );
    assertNoConsolidation(submitted, state.providers, next.providers);
    const { library } = reconcileProfileLibrary(submitted, {
      sharedProviderPreferences: {
        version: 1,
        revision: state.revision,
        providers: next.providers,
        legacyProfiles: {},
      },
    });
    if (
      !isDeepStrictEqual(state.providers, next.providers) ||
      !isDeepStrictEqual(library, this.library)
    ) {
      this.assertNoUnfinishedSave(state);
      this.assertListFileCurrent();
      const previous = this.library;
      this.writePendingRecord(state, next, library, previous);
      // In memory before the commit, so the commit's refresh writes this list to library.json.
      this.library = library;
      this.libraryWritePending = true;
      // KNOWN-LIMITATION(library-shares-revision): a list-only edit (another model, order, the
      // default) bumps the shared revision and re-projects unchanged groups to daemons; accepted
      // because one revision is what makes an older app's concurrent save conflict; to close:
      // give the list its own revision once older apps are retired.
      // KNOWN-LIMITATION(list-save-needs-list-file): while library.json cannot be written, list
      // saves are refused and older-app saves still work; accepted because a save answers success
      // only once both files hold it; to close: nothing short of a writable state folder.
      this.listSaveInProgress = true;
      let failure: unknown = null;
      try {
        this.commit(next);
      } catch (error) {
        failure = error;
      } finally {
        this.listSaveInProgress = false;
      }
      if (failure !== null || this.libraryWritePending) {
        const cause =
          failure instanceof Error
            ? failure.message
            : this.lastLibraryWriteError || String(failure);
        // The list the commit tried to write, for the read-back.
        this.undoListSave({ state, next, library: this.library ?? library, previous, cause });
      }
    }
    const saved = this.snapshot();
    if (!saved) throw new Error("Missing installation profiles");
    return saved;
  }

  /** The previous list must be the one on disk, so a failed save can be compared with it. */
  private assertListFileCurrent(): void {
    if (this.libraryWritePending && this.library) this.writeLibraryFile(this.library);
    if (this.libraryWritePending) throw new ProfileListNotSaved(this.lastLibraryWriteError);
  }

  /**
   * The pending record first, with the last confirmed state, so that state stays on disk until
   * the save's outcome is read back. A failure here changes nothing: a record that landed still
   * names the previous state, which is what both files hold.
   */
  private writePendingRecord(
    state: ProfileSharingState,
    next: ProfileSharingState,
    library: ProfileLibrary,
    previous: ProfileLibrary | null,
  ): void {
    const prior = previous
      ? { previous: { revision: state.revision, providers: state.providers, library: previous } }
      : {};
    try {
      this.journal.writePendingLibrary?.({
        version: 1,
        revision: state.revision + 1,
        providers: next.providers,
        library,
        ...prior,
      });
    } catch (error) {
      throw new ProfileListNotSaved(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * A list save with a failed write. It tries to put back the list, then the groups (at the same
   * revision; nothing outside this synchronous save saw the new one), then assumes nothing: it
   * reads both files back. Both hold the save → saved. Both hold the previous state → refused,
   * nothing changed. Anything else → unfinished: the pending record, which holds both, stays and
   * decides at the next recovery.
   */
  private undoListSave(input: {
    state: ProfileSharingState;
    next: ProfileSharingState;
    library: ProfileLibrary;
    previous: ProfileLibrary | null;
    cause: string;
  }): void {
    const { state, next, library, previous, cause } = input;
    if (previous) {
      try {
        this.journal.writeLibrary?.(previous);
      } catch {
        // Read back below.
      }
    }
    try {
      this.journal.write(state);
    } catch {
      // Read back below.
    }
    let storedState: ProfileSharingState | null | undefined;
    let storedList: ProfileLibrary | null | undefined;
    try {
      storedState = this.journal.read();
    } catch {
      storedState = undefined;
    }
    try {
      storedList = this.journal.readLibrary?.() ?? null;
    } catch {
      storedList = undefined;
    }
    const groupsAre = (target: ProfileSharingState) =>
      storedState != null &&
      storedState.revision === target.revision &&
      isDeepStrictEqual(storedState.providers, target.providers);
    if (groupsAre(next) && isDeepStrictEqual(storedList, library)) {
      this.state = next;
      this.library = library;
      this.libraryWritePending = false;
      this.clearPendingLibraryFile();
      return;
    }
    if (groupsAre(state) && isDeepStrictEqual(storedList, previous)) {
      this.state = state;
      this.library = previous;
      this.libraryWritePending = false;
      this.clearPendingLibraryFile();
      throw new ProfileListNotSaved(cause);
    }
    // Memory follows the disk where it can be read, and serves the list the record stands for.
    this.state = storedState ?? state;
    const pending = this.readPendingRecord();
    this.library =
      (pending && this.listForPending(this.state, pending)) ??
      (storedList === undefined ? previous : storedList);
    this.libraryWritePending = true;
    this.unfinishedSaveOutstanding = true;
    throw new ProfileSaveUnfinished(cause);
  }

  private validatedProviders(
    state: ProfileSharingState,
    providers: InstallationProfilesPatch["providers"],
    library?: ProfileLibrary | null,
  ): ProfileSharingState {
    const next = structuredClone(state);
    next.providers = ProvidersSchema.parse(providers);
    // COMPAT(uncappedProfile): added in vorteo.494, remove after 2027-04-14 once editors preserve this flag.
    // Omission from an older editor is not permission to restore a finite cap.
    for (const [type, group] of Object.entries(next.providers)) {
      const previous = state.providers[type];
      if (
        group.defaults.uncappedWorkers === undefined &&
        previous?.defaults.uncappedWorkers !== undefined
      ) {
        group.defaults.uncappedWorkers = previous.defaults.uncappedWorkers;
      }
      for (const workflow of group.workflows) {
        const prior = previous?.workflows.find((item) => item.id === workflow.id);
        if (workflow.uncappedWorkers === undefined && prior?.uncappedWorkers !== undefined) {
          workflow.uncappedWorkers = prior.uncappedWorkers;
        }
      }
    }
    if (
      Object.values(next.providers).some((group) =>
        [group.defaults, ...group.workflows].some((profile) => profile.uncappedWorkers === true),
      ) &&
      !this.capabilityEnvironments().every(
        (environment) => environment.uncappedManagedWorkers === true,
      )
    ) {
      throw new ProfileSaveRefused("Update the Host before selecting uncapped workers.");
    }
    this.validateWorkerEdits(state, next);
    this.validateDefinitions(next, library);
    return next;
  }

  private validateDefinitions(next: ProfileSharingState, library?: ProfileLibrary | null): void {
    this.validateRetainedWorkflows(next, library);
    validateProviderPreferences({
      preferences: {
        version: 1,
        revision: next.revision,
        providers: next.providers,
        legacyProfiles: {},
      },
      providers: {},
      legacyProfiles: [],
      ...(library ? { libraryProfiles: library.profiles } : {}),
    });
  }

  admission(serverId: string): SharedProviderPreferences {
    const state = this.state;
    const projection = state?.sources[serverId]?.projection;
    if (!state || !projection) throw new Error("Installation profile migration is incomplete");
    return {
      ...structuredClone(projection),
      revision: state.revision,
      providers: structuredClone(state.providers),
    };
  }

  private async resolveConflict(input: {
    serverId: string;
    expectedRevision: number;
    choice: "shared" | "environment";
  }): Promise<void> {
    if (!this.state || this.state.revision !== input.expectedRevision)
      throw new ProfileSharingConflict(["revision"]);
    if (input.choice === "environment")
      throw new ProfileSaveRefused(
        "Environment profiles are read-only projections. Edit installation profiles instead.",
      );
    await this.reconcile();
  }

  private validateWorkerEdits(state: ProfileSharingState, next: ProfileSharingState): void {
    for (const [type, group] of Object.entries(next.providers)) {
      const previous = state.providers[type];
      for (const [index, profile] of [group.defaults, ...group.workflows].entries()) {
        const original =
          index === 0
            ? previous?.defaults
            : previous?.workflows.find((item) => item.id === group.workflows[index - 1].id);
        // COMPAT(workerTeams): older editors omit the team when replacing a profile.
        if (profile.workerProfileIds === undefined && original?.workerProfileIds !== undefined)
          profile.workerProfileIds = [...original.workerProfileIds];
        if (
          !isDeepStrictEqual(profile.workerProfileIds, original?.workerProfileIds) &&
          !this.capabilityEnvironments().every((environment) => environment.workerTeams === true)
        )
          throw new ProfileSaveRefused("Update the Host before changing a worker team.");
        if (profile.workerProfileIds !== undefined) {
          // COMPAT(workerTeams): older daemons resolve the first member through the legacy slot.
          // Empty strings also block inherited worker and account defaults after rollback.
          profile.workerProfileId = profile.workerProfileIds[0] ?? "";
          if (index > 0 && group.defaults.workerAccount) profile.workerAccount = "";
          else delete profile.workerAccount;
        }
        if (
          profile.workerAccount &&
          profile.workerAccount !== original?.workerAccount &&
          !this.capabilityEnvironments().every((environment) => environment.workerAccounts === true)
        )
          throw new ProfileSaveRefused("Update the Host before selecting a worker account.");
      }
    }
  }

  private validateRetainedWorkflows(
    state: ProfileSharingState,
    library?: ProfileLibrary | null,
  ): void {
    for (const source of Object.values(state.sources)) {
      const projection = source.projection;
      if (!projection) throw new ProfileSharingConflict(["migration"]);
      for (const [id, binding] of Object.entries(projection.legacyProfiles))
        assertRetainedWorkflow(
          state,
          binding.providerType,
          binding.workflowId,
          `the earlier profile id ${id}`,
          library,
        );
      for (const [type, aliases] of Object.entries(projection.workflowAliases ?? {})) {
        for (const [id, target] of Object.entries(aliases))
          assertRetainedWorkflow(state, type, target, `the earlier workflow id ${id}`, library);
      }
    }
    for (const [type, group] of Object.entries(state.providers)) {
      assertWorkerReference(
        state,
        group.defaults.workerProfileId,
        `the ${type} default worker`,
        library,
      );
      for (const workflow of group.workflows)
        assertWorkerReference(
          state,
          workflow.workerProfileId,
          `the worker setting of "${workflow.id}"`,
          library,
        );
    }
    if (library) {
      for (const profile of library.profiles) {
        if (!isLibraryOnlyProfile(profile)) continue;
        const refs = [
          ...(profile.workerProfileId ? [profile.workerProfileId] : []),
          ...(profile.workerProfileIds ?? []),
        ];
        for (const ref of refs) {
          assertWorkerReference(state, ref, `the worker setting of "${profile.name}"`, library);
        }
      }
    }
  }

  private commit(state: ProfileSharingState, canonicalChange = true): void {
    state.revision = (this.state?.revision ?? 0) + Number(canonicalChange);
    this.journal.write(state);
    this.state = state;
    this.refreshLibrary();
  }

  private async reconcile(): Promise<void> {
    if (this.unfinishedSaveOutstanding) this.recoverUnfinishedSave();
    else if (this.libraryWritePending && this.library) this.writeLibraryFile(this.library);
    // Starter profiles and consolidation change the groups; they wait while an unfinished list
    // save is only in its pending record. Environment refreshes do not change the groups.
    const groupsMayChange = !this.unfinishedSaveOutstanding;
    const observations = await Promise.allSettled(
      this.environments.map((environment) => environment.read()),
    );
    const configs: Record<string, MutableDaemonConfig> = {};
    for (const [index, observation] of observations.entries()) {
      if (observation.status === "fulfilled")
        configs[this.environments[index].serverId] = observation.value;
    }
    if (!this.state) {
      if (Object.keys(configs).length !== this.environments.length)
        throw new Error("Connect every environment before importing shared profiles");
      const imports = this.environments.map(({ serverId }) => {
        const preferences = configs[serverId].sharedProviderPreferences;
        if (!preferences)
          throw new Error(
            "Update every daemon to shared provider preferences before importing profiles",
          );
        return {
          serverId,
          preferences: prepareEnvironmentProfiles(configs[serverId], serverId),
          providers: configs[serverId].providers,
        };
      });
      const imported = importEnvironmentProfiles(imports);
      const backups: Parameters<ProfileSharingJournal["backup"]>[0] = {};
      const sources: ProfileSharingState["sources"] = {};
      for (const { serverId, preferences } of imports) {
        backups[serverId] = {
          agentProfiles: configs[serverId].agentProfiles,
          sharedProviderPreferences: configs[serverId].sharedProviderPreferences,
        };
        const retainedWorkflows: Record<string, string[]> = {};
        for (const binding of Object.values(preferences.legacyProfiles)) {
          const id = imported.workflowIds[serverId][binding.providerType][binding.workflowId];
          retainedWorkflows[binding.providerType] ??= [];
          retainedWorkflows[binding.providerType].push(id);
        }
        sources[serverId] = {
          projection: projectEnvironmentProfiles({
            config: { ...configs[serverId], sharedProviderPreferences: preferences },
            providers: imported.providers,
            workflowIds: imported.workflowIds[serverId],
          }),
          base: preferences.providers,
          workflowIds: imported.workflowIds[serverId],
          error: null,
          conflicts: [],
          conflictValues: [],
          conflictRevision: null,
          retainedWorkflows,
        };
      }
      shareWorkerAccountBindings(
        imports.map(({ serverId }) => {
          const preferences = sources[serverId].projection;
          if (!preferences) throw new Error("Missing imported profile projection");
          return { preferences, providers: configs[serverId].providers };
        }),
      );
      validateProviderPreferences({
        preferences: { version: 1, revision: 1, providers: imported.providers, legacyProfiles: {} },
        providers: {},
        legacyProfiles: [],
      });
      this.journal.backup(backups);
      this.commit({
        version: 1,
        revision: 1,
        providers: imported.providers,
        sources,
        provisionedProviders: [],
      });
    }
    if (
      groupsMayChange &&
      Object.values(this.state?.sources ?? {}).some((source) => !source.projection)
    ) {
      this.upgradeLegacyJournal(configs);
    }
    if (groupsMayChange) {
      this.provisionStarterProfiles(configs);
      this.consolidateLibrary(configs);
    }
    for (const [index, observation] of observations.entries()) {
      await this.reconcileEnvironment(this.environments[index], observation);
    }
  }

  private provisionStarterProfiles(configs: Record<string, MutableDaemonConfig>): void {
    if (!this.state) return;
    const next = structuredClone(this.state);
    for (const environment of this.environments) {
      const config = configs[environment.serverId];
      if (!config) continue;
      for (const provider of environment.readyProviders ?? []) {
        const type = resolveProviderType(provider, config.providers);
        if (next.provisionedProviders.includes(type)) continue;
        next.provisionedProviders.push(type);
        const group = next.providers[type] ?? {
          defaults: {},
          preferredModels: [],
          preferredThinkingOptions: [],
          workflows: [],
          defaultWorkflowId: null,
        };
        // Keep user profiles intact. An empty starter inherits the provider's current
        // launch defaults, so model catalog changes cannot strand a fresh install.
        if (group.workflows.length === 0) {
          group.workflows.push({ id: "starter", name: "Default", provider: type });
          group.defaultWorkflowId = "starter";
        }
        next.providers[type] = group;
      }
    }
    if (!isDeepStrictEqual(next, this.state)) this.commit(next);
  }

  private consolidateLibrary(configs: Record<string, MutableDaemonConfig>): void {
    if (!this.state) return;
    const normalized = consolidateProfileDefinitions({
      version: 1,
      revision: this.state.revision,
      providers: this.state.providers,
      legacyProfiles: {},
    });
    if (isDeepStrictEqual(normalized.providers, this.state.providers)) return;
    if (Object.keys(configs).length !== this.environments.length) return;
    const next = structuredClone(this.state);
    for (const source of Object.values(next.sources)) {
      if (!source.projection) throw new Error("Missing profile projection during consolidation");
      source.projection = consolidateProfileDefinitions({
        ...source.projection,
        providers: next.providers,
      });
      for (const [type, mapping] of Object.entries(source.workflowIds)) {
        const aliases = source.projection.workflowAliases?.[type] ?? {};
        for (const [oldId, id] of Object.entries(mapping)) mapping[oldId] = aliases[id] ?? id;
      }
      for (const [type, ids] of Object.entries(source.retainedWorkflows)) {
        const aliases = source.projection.workflowAliases?.[type] ?? {};
        source.retainedWorkflows[type] = [...new Set(ids.map((id) => aliases[id] ?? id))];
      }
    }
    next.providers = normalized.providers;
    const backups: Parameters<ProfileSharingJournal["backup"]>[0] = {};
    for (const [id, config] of Object.entries(configs))
      backups[id] = {
        agentProfiles: config.agentProfiles,
        sharedProviderPreferences: config.sharedProviderPreferences,
      };
    this.journal.backup(backups);
    this.commit(next);
  }

  private upgradeLegacyJournal(configs: Record<string, MutableDaemonConfig>): void {
    if (!this.state) throw new Error("Missing profile journal");
    if (Object.keys(configs).length !== this.environments.length)
      throw new Error("Connect every environment before migrating installation profile authority");
    const next = structuredClone(this.state);
    const backups: Parameters<ProfileSharingJournal["backup"]>[0] = {};
    for (const { serverId } of this.environments) {
      const config = configs[serverId];
      const preferences = config.sharedProviderPreferences;
      if (!preferences)
        throw new Error("Update every daemon before migrating installation profiles");
      backups[serverId] = {
        agentProfiles: config.agentProfiles,
        sharedProviderPreferences: preferences,
      };
      const source = next.sources[serverId];
      if (!source) throw new Error("Installation environment identity changed");
      const remapped = structuredClone(preferences);
      remapped.providers = structuredClone(next.providers);
      for (const binding of Object.values(remapped.legacyProfiles))
        binding.workflowId =
          source.workflowIds[binding.providerType]?.[binding.workflowId] ?? binding.workflowId;
      const normalized = prepareEnvironmentProfiles(
        { ...config, sharedProviderPreferences: remapped },
        serverId,
      );
      source.projection = projectEnvironmentProfiles({
        config: { ...config, sharedProviderPreferences: normalized },
        providers: normalized.providers,
        workflowIds: source.workflowIds,
      });
      canonicalizeWorkerReferences(source.projection, config.providers);
      next.providers = source.projection.providers;
      for (const binding of Object.values(normalized.legacyProfiles)) {
        source.retainedWorkflows[binding.providerType] ??= [];
        if (!source.retainedWorkflows[binding.providerType].includes(binding.workflowId))
          source.retainedWorkflows[binding.providerType].push(binding.workflowId);
      }
    }
    shareWorkerAccountBindings(
      this.environments.map(({ serverId }) => {
        const preferences = next.sources[serverId].projection;
        if (!preferences) throw new Error("Missing upgraded profile projection");
        return { preferences, providers: configs[serverId].providers };
      }),
    );
    this.validateRetainedWorkflows(next);
    validateProviderPreferences({
      preferences: {
        version: 1,
        revision: next.revision,
        providers: next.providers,
        legacyProfiles: {},
      },
      providers: {},
      legacyProfiles: [],
    });
    this.journal.backup(backups);
    this.commit(next);
  }

  private async reconcileEnvironment(
    environment: ProfileEnvironment,
    observation: PromiseSettledResult<MutableDaemonConfig>,
  ): Promise<void> {
    const state = this.state;
    if (!state) throw new Error("Missing profile sharing journal");
    const next = structuredClone(state);
    const source = next.sources[environment.serverId];
    if (!source)
      throw new Error(
        "Profile sharing environment identity changed; review migration before joining it",
      );
    if (observation.status === "rejected") {
      source.error =
        "Environment is offline. New profile launches require the coordinator; this cache will refresh after reconnecting.";
      if (!isDeepStrictEqual(state, next)) this.commit(next, false);
      return;
    }
    const config = observation.value;
    const preferences = config.sharedProviderPreferences;
    if (!preferences) {
      source.error = "Update this daemon before synchronizing profiles.";
      if (!isDeepStrictEqual(state, next)) this.commit(next, false);
      return;
    }
    try {
      if (!source.projection) throw new Error("Installation profile migration is incomplete");
      source.error = null;
      source.conflicts = [];
      source.conflictValues = [];
      source.conflictRevision = null;
      const target = {
        ...structuredClone(source.projection),
        revision: preferences.revision,
        providers: structuredClone(state.providers),
      };
      target.installation = {
        installationId: this.installationId,
        environment: environment.kind,
        serverId: environment.serverId,
        revision: state.revision,
      };
      source.projection = structuredClone(target);
      if (!isDeepStrictEqual(state, next)) this.commit(next, false);
      const outgoing = legacyProjectionForDaemon(target);
      if (isDeepStrictEqual(outgoing, preferences)) return;
      const saved = await environment.patch({
        sharedProviderPreferences: outgoing,
        expectedProviderPreferencesRevision: preferences.revision,
      });
      if (!saved.sharedProviderPreferences)
        throw new Error("Daemon did not retain shared profiles");
      const acknowledged = structuredClone(this.state);
      if (!acknowledged) throw new Error("Missing profile sharing journal");
      acknowledged.sources[environment.serverId].base = saved.sharedProviderPreferences.providers;
      this.commit(acknowledged, false);
    } catch (error) {
      const failed = structuredClone(this.state);
      if (!failed) throw error;
      const failedSource = failed.sources[environment.serverId];
      if (error instanceof ProfileSharingConflict) {
        failedSource.conflicts = error.fields;
        failedSource.conflictValues = error.values;
        failedSource.conflictRevision = preferences.revision;
        failedSource.error = error.message;
      } else {
        failedSource.error =
          "Profile cache refresh failed. Canonical profiles are retained; refresh will retry with the current daemon revision.";
      }
      if (!isDeepStrictEqual(this.state, failed)) this.commit(failed, false);
    }
  }
}
