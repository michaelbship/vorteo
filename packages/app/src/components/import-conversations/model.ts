import type {
  ImportConversationEntry,
  ImportConversationResultItem,
  ImportConversationsResult,
} from "@getpaseo/client/internal/daemon-client";
import { i18n } from "@/i18n/i18next";

/**
 * Bring in conversations. The Host finds the conversations, plans the import
 * and verifies each thread it creates; this module shapes those answers for the
 * four steps. Nothing here talks to the Host.
 */

/** "Recent" means the last 30 days (the design's working number). */
export const RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** The Host takes at most this many conversations in one request. */
export const IMPORT_BATCH_LIMIT = 2000;
/** Rows drawn at once in Let me pick; the search narrows the rest. */
export const PICK_ROWS_LIMIT = 200;

export type SelectionMode = "recent" | "all" | "pick";
export type TickState = "none" | "some" | "all";
export type FoundStatus = "connect-host" | "loading" | "failed" | "nothing-found" | "found";

export interface ConversationSelection {
  providerId: string;
  providerHandleId: string;
}

export interface ProgramCount {
  label: string;
  /** The program's provider family, which lends it its icon. */
  provider: string;
  count: number;
  /** An account of this program reached the Host's listing limit, so more may exist. */
  hasMore: boolean;
}

export interface ProviderErrorRow {
  provider: string;
  label: string;
}

export interface ProjectGroup {
  /** The project's id, or the folder for a project the import would create. */
  key: string;
  name: string;
  isKnownProject: boolean;
  entries: ImportConversationEntry[];
}

export interface ProjectChange {
  key: string;
  name: string;
  isNewProject: boolean;
  existing: number;
  added: number;
}

export interface ImportPlan {
  conversationCount: number;
  changes: ProjectChange[];
  /** Projects with threads that the import leaves alone. */
  unchangedCount: number;
  /** Names of the projects the import would make, which the owner may leave out. */
  newProjectNames: string[];
  /** Conversations that would go into those new projects. */
  newProjectConversationCount: number;
}

export interface LeftOutCounts {
  inVorteo: number;
  archived: number;
  inUse: number;
  folderMissing: number;
}

export interface RunFailure {
  key: string;
  title: string;
  reason: string;
}

export interface RunProject {
  key: string;
  name: string;
  count: number;
  /** A verified thread in the project, opened to take the owner there. */
  agentId: string;
  cwd: string;
}

export interface RunSummary {
  /** Conversations the Host imported and then verified. */
  verified: number;
  /** Conversations that now have a thread this run could not confirm. */
  unconfirmed: RunFailure[];
  /** Conversations with no thread, which Try again may bring in. */
  failures: RunFailure[];
  /** Conversations that changed on the Host after the check, so it left them out. */
  changed: number;
  /** Conversations the Host could no longer find. */
  missing: number;
  projects: RunProject[];
}

export function getSessionKey(entry: ConversationSelection): string {
  return `${entry.providerId}:${entry.providerHandleId}`;
}

export function getSessionTitle(entry: { title: string | null }): string {
  const title = entry.title?.trim();
  return title || i18n.t("importConversations.untitled");
}

export function isImportable(entry: Pick<ImportConversationEntry, "status">): boolean {
  return entry.status === "available";
}

/** What the Host found, added up per program rather than per account. */
export function countPrograms(
  entries: ReadonlyArray<ImportConversationEntry>,
  limitedProviders: ReadonlyArray<string>,
): ProgramCount[] {
  const limited = new Set(limitedProviders);
  const programs = new Map<string, ProgramCount>();
  for (const entry of entries) {
    const program = programs.get(entry.programId) ?? {
      label: entry.programLabel,
      provider: entry.programId,
      count: 0,
      hasMore: false,
    };
    program.count += 1;
    program.hasMore ||= limited.has(entry.providerId);
    programs.set(entry.programId, program);
  }
  return [...programs.values()];
}

export function countLeftOut(entries: ReadonlyArray<ImportConversationEntry>): LeftOutCounts {
  const counts: LeftOutCounts = { inVorteo: 0, archived: 0, inUse: 0, folderMissing: 0 };
  for (const entry of entries) {
    if (entry.status === "in_vorteo") counts.inVorteo += 1;
    else if (entry.status === "archived_in_vorteo") counts.archived += 1;
    else if (entry.status === "in_use") counts.inUse += 1;
    else if (entry.status === "folder_missing") counts.folderMissing += 1;
  }
  return counts;
}

export function selectRecentEntries(
  entries: ReadonlyArray<ImportConversationEntry>,
  now: number,
): ImportConversationEntry[] {
  const oldest = now - RECENT_WINDOW_MS;
  return entries.filter(
    (entry) => isImportable(entry) && new Date(entry.lastActivityAt).getTime() >= oldest,
  );
}

/** Recent is the lighter first step; with nothing recent only Everything has anything to offer. */
export function defaultSelectionMode(
  entries: ReadonlyArray<ImportConversationEntry>,
  now: number,
): SelectionMode {
  return selectRecentEntries(entries, now).length > 0 ? "recent" : "all";
}

export function resolveChosenEntries(input: {
  entries: ReadonlyArray<ImportConversationEntry>;
  mode: SelectionMode;
  pickedKeys: ReadonlySet<string>;
  now: number;
}): ImportConversationEntry[] {
  if (input.mode === "recent") return selectRecentEntries(input.entries, input.now);
  const importable = input.entries.filter(isImportable);
  if (input.mode === "all") return importable;
  return importable.filter((entry) => input.pickedKeys.has(getSessionKey(entry)));
}

/**
 * Conversations sorted into the projects the Host says they will join, most
 * recently active first. A project the import would make is known by its folder.
 */
export function groupEntriesByProject(
  entries: ReadonlyArray<ImportConversationEntry>,
): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();
  for (const entry of entries) {
    const key = entry.placement.projectId ?? `new:${entry.cwd}`;
    const group = groups.get(key) ?? {
      key,
      name: entry.placement.projectName,
      isKnownProject: entry.placement.placement !== "new_project",
      entries: [],
    };
    group.entries.push(entry);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function filterGroupsByTitle(
  groups: ReadonlyArray<ProjectGroup>,
  query: string,
): ProjectGroup[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...groups];
  return groups.flatMap((group) => {
    const entries = group.entries.filter((entry) =>
      getSessionTitle(entry).toLowerCase().includes(needle),
    );
    return entries.length > 0 ? [{ ...group, entries }] : [];
  });
}

function importableKeys(group: ProjectGroup): string[] {
  return group.entries.filter(isImportable).map(getSessionKey);
}

export function countImportable(group: ProjectGroup): number {
  return importableKeys(group).length;
}

export function countPicked(group: ProjectGroup, pickedKeys: ReadonlySet<string>): number {
  return importableKeys(group).filter((key) => pickedKeys.has(key)).length;
}

export function resolveGroupTick(group: ProjectGroup, pickedKeys: ReadonlySet<string>): TickState {
  const picked = countPicked(group, pickedKeys);
  if (picked === 0) return "none";
  return picked === countImportable(group) ? "all" : "some";
}

/** A project's tick chooses all it can bring in, unless all of that is chosen already. */
export function toggleGroupPicked(
  group: ProjectGroup,
  pickedKeys: ReadonlySet<string>,
): Set<string> {
  const next = new Set(pickedKeys);
  const clear = resolveGroupTick(group, pickedKeys) === "all";
  for (const key of importableKeys(group)) {
    if (clear) next.delete(key);
    else next.add(key);
  }
  return next;
}

export function toggleEntryPicked(key: string, pickedKeys: ReadonlySet<string>): Set<string> {
  const next = new Set(pickedKeys);
  if (!next.delete(key)) next.add(key);
  return next;
}

export function toSelection(
  entries: ReadonlyArray<ConversationSelection>,
): ConversationSelection[] {
  return entries.map((entry) => ({
    providerId: entry.providerId,
    providerHandleId: entry.providerHandleId,
  }));
}

/** A short stable key for a choice, so a check answer belongs to the choice it was asked for. */
export function selectionKey(selection: ReadonlyArray<ConversationSelection>): string {
  const keys = selection.map(getSessionKey).sort();
  let hash = 0;
  for (const key of keys) {
    for (let index = 0; index < key.length; index += 1) {
      hash = (Math.imul(hash, 31) + key.charCodeAt(index)) | 0;
    }
    hash = (Math.imul(hash, 31) + 10) | 0;
  }
  return `${keys.length}:${(hash >>> 0).toString(36)}`;
}

function isNewProjectItem(item: Pick<ImportConversationResultItem, "placement">): boolean {
  return item.placement?.placement === "new_project" && item.placement.projectId === null;
}

/**
 * Exactly what the Check step said it would bring in: the dry run's planned
 * conversations, without those in new projects when the owner leaves them out.
 */
export function planSelection(
  dryRun: Pick<ImportConversationsResult, "items">,
  leaveOutNewProjects: boolean,
): ConversationSelection[] {
  return toSelection(
    dryRun.items.filter(
      (item) => item.outcome === "will_import" && !(leaveOutNewProjects && isNewProjectItem(item)),
    ),
  );
}

/**
 * The Check step's picture, read from the Host's dry run, which plans new
 * projects as made. Leaving them out takes their conversations off the count.
 */
export function buildImportPlan(
  dryRun: Pick<ImportConversationsResult, "items" | "projects" | "otherProjectCount">,
  leaveOutNewProjects: boolean,
): ImportPlan {
  const newProjects = dryRun.projects.filter((project) => project.isNew);
  const kept = leaveOutNewProjects
    ? dryRun.projects.filter((project) => !project.isNew)
    : dryRun.projects;
  return {
    conversationCount: kept.reduce((sum, project) => sum + project.threadsAdded, 0),
    // Two new projects can share a folder name, so a new one is keyed by its place too.
    changes: kept.map((project, index) => ({
      key: project.projectId ?? `new:${index}:${project.projectName}`,
      name: project.projectName,
      isNewProject: project.isNew,
      existing: project.isNew ? 0 : project.threadsNow,
      added: project.threadsAdded,
    })),
    unchangedCount: dryRun.otherProjectCount,
    newProjectNames: newProjects.map((project) => project.projectName),
    newProjectConversationCount: newProjects.reduce(
      (sum, project) => sum + project.threadsAdded,
      0,
    ),
  };
}

/** Reasons the Host gives for leaving a conversation out of a run. */
const CHANGED_REASONS = new Set(["in_vorteo", "archived_in_vorteo", "in_use", "folder_missing"]);

/**
 * The Done step's account of a run. It counts only what the Host verified as
 * brought in, keeps the Host's own reason for each failure, and names
 * conversations that have a thread the run could not confirm apart from those
 * with none.
 */
type RunCategory = "verified" | "unconfirmed" | "changed" | "missing" | "leftOut" | "failed";

function classifyResult(item: ImportConversationResultItem, lostBefore: boolean): RunCategory {
  if (item.outcome === "imported" && item.verified === true && item.agentId) return "verified";
  // A thread exists that this run could not confirm, or that came in while the connection was down.
  if (item.agentId && item.outcome !== "skipped") return "unconfirmed";
  if (item.outcome !== "skipped") return "failed";
  if (item.reason === "in_vorteo" && lostBefore) return "unconfirmed";
  if (item.reason === "not_found") return "missing";
  return item.reason && CHANGED_REASONS.has(item.reason) ? "changed" : "leftOut";
}

/**
 * The Done step's account of a run. It counts only what the Host verified as
 * brought in, keeps the Host's own reason for each failure, and names
 * conversations that have a thread the run could not confirm apart from those
 * with none.
 */
export function summarizeRun(
  results: ReadonlyMap<string, ImportConversationResultItem>,
  lostBefore: ReadonlySet<string>,
  cwdByKey: ReadonlyMap<string, string>,
): RunSummary {
  const summary: RunSummary = {
    verified: 0,
    unconfirmed: [],
    failures: [],
    changed: 0,
    missing: 0,
    projects: [],
  };
  const projects = new Map<string, RunProject>();
  for (const [key, item] of results) {
    const category = classifyResult(item, lostBefore.has(key));
    if (category === "verified") {
      summary.verified += 1;
      addToProject(projects, key, item, cwdByKey);
    } else if (category === "unconfirmed") {
      const reason =
        item.outcome === "skipped"
          ? i18n.t("importConversations.run.reason.broughtInOffline")
          : describeFailure(item);
      summary.unconfirmed.push({ key, title: getSessionTitle(item), reason });
    } else if (category === "failed") {
      summary.failures.push({ key, title: getSessionTitle(item), reason: describeFailure(item) });
    } else if (category === "changed") {
      summary.changed += 1;
    } else if (category === "missing") {
      summary.missing += 1;
    }
  }
  summary.projects = [...projects.values()];
  return summary;
}

function addToProject(
  projects: Map<string, RunProject>,
  key: string,
  item: ImportConversationResultItem,
  cwdByKey: ReadonlyMap<string, string>,
): void {
  const projectKey = item.placement?.projectId ?? item.placement?.projectName ?? key;
  const project = projects.get(projectKey) ?? {
    key: projectKey,
    name: item.placement?.projectName ?? getSessionTitle(item),
    count: 0,
    agentId: item.agentId ?? "",
    cwd: cwdByKey.get(key) ?? "",
  };
  project.count += 1;
  projects.set(projectKey, project);
}

/** Conversations that have no thread yet and may be tried again. */
export function retrySelection(
  results: ReadonlyMap<string, ImportConversationResultItem>,
): ConversationSelection[] {
  return toSelection(
    [...results.values()].filter(
      (item) => item.outcome !== "imported" && item.outcome !== "skipped" && !item.agentId,
    ),
  );
}

const FAILURE_KEYS: Record<string, string> = {
  not_verified: "importConversations.run.reason.notVerified",
  import_failed: "importConversations.run.reason.importFailed",
  connection_lost: "importConversations.run.reason.connectionLost",
};

export function describeFailure(item: ImportConversationResultItem): string {
  const key = (item.reason && FAILURE_KEYS[item.reason]) ?? "importConversations.run.reason.other";
  return i18n.t(key, { message: item.message ?? "" });
}
