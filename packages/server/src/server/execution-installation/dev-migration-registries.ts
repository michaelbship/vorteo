import type { DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { WorkspaceLabelDefinitionSchema } from "@getpaseo/protocol/messages";
import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import { z } from "zod";
import {
  sanitizeImportedProjectRecord,
  sanitizeImportedWorkspaceRecord,
} from "../migrations/dev-import-sanitizers.js";
import {
  addProjectToIndex,
  findMatchingProject,
  indexProjects,
} from "../migrations/dev-registry-import.migration.js";
import {
  PersistedProjectRecordSchema,
  PersistedWorkspaceRecordSchema,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
} from "../workspace-registry.js";
import {
  isContainerLocalPath,
  resolvePathPreservingMissingTail,
  validateImportedHostPath,
  type ImportedPathValidationContext,
} from "./dev-migration-paths.js";

export { isContainerLocalPath };

export const MERGEABLE_PROJECT_REGISTRIES = new Set([
  "projects/projects.json",
  "projects/workspaces.json",
  "projects/workspace-labels.json",
]);

const WORKSPACE_PATH_FIELDS = ["cwd", "worktreeRoot", "mainRepoRoot"] as const;

export interface StagedRegistryImportState {
  projects: PersistedProjectRecord[];
  projectKeyBackfills: Array<{ projectId: string; previousKey: string }>;
  workspaces: PersistedWorkspaceRecord[];
  labels: WorkspaceLabelDefinition[];
  projectIdRemap: Map<string, string>;
  projectKeyRemap: Map<string, string>;
  workspaceIdRemap: Map<string, string>;
  /** Final Host workspaceIds imported, folded, or matched by id in this run (for B1 agent validation). */
  validAgentWorkspaceIds: Set<string>;
}

export function createStagedRegistryImportState(): StagedRegistryImportState {
  return {
    projects: [],
    projectKeyBackfills: [],
    workspaces: [],
    labels: [],
    projectIdRemap: new Map(),
    projectKeyRemap: new Map(),
    workspaceIdRemap: new Map(),
    validAgentWorkspaceIds: new Set(),
  };
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function rekeyDevHostProjectKey(input: {
  key: string;
  devServerId?: string;
  hostServerId?: string;
  projectsRoot?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
}): { key: string; changed: boolean } {
  if (!input.hostServerId || !input.key.startsWith("host:")) {
    return { key: input.key, changed: false };
  }
  const sep = input.key.indexOf(":", 5);
  if (sep === -1) return { key: input.key, changed: false };
  const keyServerId = input.key.slice(5, sep);
  const keyPath = input.key.slice(sep + 1);
  if (input.devServerId && keyServerId !== input.devServerId) {
    return { key: input.key, changed: false };
  }
  if (keyServerId === input.hostServerId) {
    return { key: input.key, changed: false };
  }
  const mappedPath = input.remapPath(keyPath, input.projectsRoot).cwd;
  return { key: `host:${input.hostServerId}:${mappedPath}`, changed: true };
}

function appendPreviousKey(existing: unknown, oldKey: string): string[] {
  const list = Array.isArray(existing)
    ? existing.filter((item): item is string => typeof item === "string")
    : [];
  return list.includes(oldKey) ? list : [...list, oldKey];
}

function isExcludedItem(excludeSet: ReadonlySet<string>, itemKey: string, detail: string): boolean {
  return excludeSet.has(itemKey) || excludeSet.has(detail);
}

function stripDaemonOwnedProjectFields(raw: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw };
  delete next.systemProject;
  delete next.projectKeyPinned;
  delete next.factoryInstallation;
  return next;
}

function stripDaemonOwnedWorkspaceFields(raw: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw };
  delete next.systemMembership;
  delete next.factoryMembership;
  delete next.protected;
  // Never trust guest-supplied worktree ownership; archive uses this flag to force-remove dirs.
  next.isPaseoOwnedWorktree = false;
  return next;
}

async function prepareProjectCandidate(input: {
  raw: unknown;
  pathContext: ImportedPathValidationContext;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  result: DevMigrationResult;
}): Promise<
  | { ok: true; candidateObj: unknown; didRemap: boolean; originalKey?: string }
  | { ok: false; reason: string; unavailable?: boolean }
> {
  if (!isRecordObject(input.raw)) return { ok: true, candidateObj: input.raw, didRemap: false };
  let next = stripDaemonOwnedProjectFields(input.raw);
  let didRemap = false;
  if (typeof input.raw.rootPath === "string") {
    const pathRes = await validateImportedHostPath({
      rawPath: input.raw.rootPath,
      field: "rootPath",
      context: input.pathContext,
      remapPath: input.remapPath,
    });
    if (!pathRes.ok) return pathRes;
    if (pathRes.unremapped) {
      input.result.unremappedPathsCount = (input.result.unremappedPathsCount ?? 0) + 1;
    }
    if (pathRes.remapped) {
      didRemap = true;
      next = { ...next, rootPath: pathRes.value };
    }
  }
  let originalKey: string | undefined;
  if (typeof input.raw.projectKey === "string") {
    originalKey = input.raw.projectKey;
    const rekeyed = rekeyDevHostProjectKey({
      key: input.raw.projectKey,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      projectsRoot: input.pathContext.projectsRoot,
      remapPath: input.remapPath,
    });
    if (rekeyed.changed) {
      next = {
        ...next,
        projectKey: rekeyed.key,
        previousProjectKeys: appendPreviousKey(next.previousProjectKeys, input.raw.projectKey),
      };
    }
  }
  return { ok: true, candidateObj: next, didRemap, originalKey };
}

function recordProjectBackfill(
  staged: StagedRegistryImportState,
  matched: PersistedProjectRecord,
  originalKey?: string,
): void {
  if (!originalKey || !matched.projectKey || matched.projectKey === originalKey) return;
  staged.projectKeyRemap.set(originalKey, matched.projectKey);
  if (matched.previousProjectKeys?.includes(originalKey)) return;
  if (
    staged.projectKeyBackfills.some(
      (item) => item.projectId === matched.projectId && item.previousKey === originalKey,
    )
  ) {
    return;
  }
  staged.projectKeyBackfills.push({ projectId: matched.projectId, previousKey: originalKey });
}

async function planProjectsRegistry(input: {
  devItems: unknown[];
  hostItems: PersistedProjectRecord[];
  pathContext: ImportedPathValidationContext;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  excludeSet: ReadonlySet<string>;
  recordExcluded: (key: string) => void;
  recordConflict: (key: string, detail: string) => void;
}): Promise<{ added: number; hadConflicts: boolean }> {
  const index = indexProjects(input.hostItems);
  let added = 0;
  let hadConflicts = false;

  for (let i = 0; i < input.devItems.length; i += 1) {
    const raw = input.devItems[i];
    if (isRecordObject(raw) && raw.systemProject != null) {
      input.result.systemEntriesSkipped = (input.result.systemEntriesSkipped ?? 0) + 1;
      continue;
    }
    const itemKey = `projects/projects.json[${i}]`;
    const prepared = await prepareProjectCandidate({
      raw,
      pathContext: input.pathContext,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      remapPath: input.remapPath,
      result: input.result,
    });
    if (!prepared.ok) {
      if (prepared.unavailable && input.pathContext.recoverLegacyHistory) {
        input.result.filesSkipped += 1;
        continue;
      }
      const detail = `${itemKey}: ${prepared.reason}`;
      if (isExcludedItem(input.excludeSet, itemKey, detail)) {
        input.recordExcluded(itemKey);
      } else {
        hadConflicts = true;
        input.recordConflict(itemKey, detail);
      }
      continue;
    }
    const parsed = PersistedProjectRecordSchema.safeParse(prepared.candidateObj);
    if (!parsed.success) {
      const detail = `${itemKey}: invalid project record`;
      if (isExcludedItem(input.excludeSet, itemKey, detail)) {
        input.recordExcluded(itemKey);
      } else {
        hadConflicts = true;
        input.recordConflict(itemKey, detail);
      }
      continue;
    }
    const record = sanitizeImportedProjectRecord({
      parsed: parsed.data,
      rootPath: parsed.data.rootPath,
      projectKey: parsed.data.projectKey ?? null,
      previousProjectKeys: parsed.data.previousProjectKeys,
    });
    const matched = findMatchingProject(index, record);
    if (matched) {
      input.result.projectsMatchedExisting = (input.result.projectsMatchedExisting ?? 0) + 1;
      if (matched.projectId !== record.projectId) {
        input.staged.projectIdRemap.set(record.projectId, matched.projectId);
      }
      recordProjectBackfill(input.staged, matched, prepared.originalKey);
      continue;
    }
    if (prepared.originalKey && record.projectKey && record.projectKey !== prepared.originalKey) {
      input.staged.projectKeyRemap.set(prepared.originalKey, record.projectKey);
    }
    if (prepared.didRemap) input.result.cwdRemapped += 1;
    input.staged.projects.push(record);
    addProjectToIndex(index, record);
    added += 1;
  }

  return { added, hadConflicts };
}

async function prepareWorkspaceCandidate(input: {
  raw: unknown;
  pathContext: ImportedPathValidationContext;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
}): Promise<
  | { ok: true; candidateObj: unknown; didRemap: boolean; resolvedCwd?: string }
  | { ok: false; reason: string; unavailable?: boolean }
> {
  if (!isRecordObject(input.raw)) return { ok: true, candidateObj: input.raw, didRemap: false };
  const next = stripDaemonOwnedWorkspaceFields(input.raw);
  let didRemap = false;
  let resolvedCwd: string | undefined;
  for (const field of WORKSPACE_PATH_FIELDS) {
    const rawVal = input.raw[field];
    if (typeof rawVal !== "string") continue;
    const pathRes = await validateImportedHostPath({
      rawPath: rawVal,
      field,
      context: input.pathContext,
      remapPath: input.remapPath,
    });
    if (!pathRes.ok) return pathRes;
    if (pathRes.unremapped) {
      input.result.unremappedPathsCount = (input.result.unremappedPathsCount ?? 0) + 1;
    }
    if (field === "cwd") {
      resolvedCwd = pathRes.resolvedPath;
      if (pathRes.remapped) didRemap = true;
    }
    if (pathRes.remapped) {
      next[field] = pathRes.value;
    }
  }
  if (typeof input.raw.projectId === "string") {
    const mappedProjectId = input.staged.projectIdRemap.get(input.raw.projectId);
    if (mappedProjectId) {
      next.projectId = mappedProjectId;
    }
  }
  if (
    isRecordObject(input.raw.projectMembership) &&
    typeof input.raw.projectMembership.key === "string"
  ) {
    const oldKey = input.raw.projectMembership.key;
    const mappedKey =
      input.staged.projectKeyRemap.get(oldKey) ??
      rekeyDevHostProjectKey({
        key: oldKey,
        devServerId: input.devServerId,
        hostServerId: input.hostServerId,
        projectsRoot: input.pathContext.projectsRoot,
        remapPath: input.remapPath,
      }).key;
    if (mappedKey !== oldKey) {
      next.projectMembership = { ...input.raw.projectMembership, key: mappedKey };
    }
  }
  return { ok: true, candidateObj: next, didRemap, resolvedCwd };
}

async function indexHostWorkspacesByCwd(
  hostItems: readonly PersistedWorkspaceRecord[],
): Promise<Map<string, PersistedWorkspaceRecord>> {
  const hostByResolvedCwd = new Map<string, PersistedWorkspaceRecord>();
  for (const hostWs of hostItems) {
    const resolved = await resolvePathPreservingMissingTail(hostWs.cwd);
    const existing = hostByResolvedCwd.get(resolved);
    // Prefer active Host workspace over archived when folding by cwd.
    if (!existing || (existing.archivedAt !== null && hostWs.archivedAt === null)) {
      hostByResolvedCwd.set(resolved, hostWs);
    }
  }
  return hostByResolvedCwd;
}

async function planWorkspacesRegistry(input: {
  devItems: unknown[];
  hostItems: PersistedWorkspaceRecord[];
  pathContext: ImportedPathValidationContext;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  excludeSet: ReadonlySet<string>;
  recordExcluded: (key: string) => void;
  recordConflict: (key: string, detail: string) => void;
}): Promise<{ added: number; hadConflicts: boolean }> {
  const hostIds = new Set(input.hostItems.map((item) => item.workspaceId));
  const hostByResolvedCwd = await indexHostWorkspacesByCwd(input.hostItems);

  let added = 0;
  let hadConflicts = false;

  for (let i = 0; i < input.devItems.length; i += 1) {
    const raw = input.devItems[i];
    if (isRecordObject(raw) && raw.systemMembership != null) {
      input.result.systemEntriesSkipped = (input.result.systemEntriesSkipped ?? 0) + 1;
      continue;
    }
    const itemKey = `projects/workspaces.json[${i}]`;
    const prepared = await prepareWorkspaceCandidate({
      raw,
      pathContext: input.pathContext,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      remapPath: input.remapPath,
      staged: input.staged,
      result: input.result,
    });
    if (!prepared.ok) {
      if (prepared.unavailable && input.pathContext.recoverLegacyHistory) {
        input.result.filesSkipped += 1;
        continue;
      }
      const detail = `${itemKey}: ${prepared.reason}`;
      if (isExcludedItem(input.excludeSet, itemKey, detail)) {
        input.recordExcluded(itemKey);
      } else {
        hadConflicts = true;
        input.recordConflict(itemKey, detail);
      }
      continue;
    }
    const parsed = PersistedWorkspaceRecordSchema.safeParse(prepared.candidateObj);
    if (!parsed.success) {
      const detail = `${itemKey}: invalid workspace record`;
      if (isExcludedItem(input.excludeSet, itemKey, detail)) {
        input.recordExcluded(itemKey);
      } else {
        hadConflicts = true;
        input.recordConflict(itemKey, detail);
      }
      continue;
    }
    const record = sanitizeImportedWorkspaceRecord({
      parsed: parsed.data,
      projectId: parsed.data.projectId,
      cwd: parsed.data.cwd,
      worktreeRoot: parsed.data.worktreeRoot ?? null,
      mainRepoRoot: parsed.data.mainRepoRoot ?? null,
      projectMembership: parsed.data.projectMembership ?? null,
    });
    if (hostIds.has(record.workspaceId)) {
      input.staged.validAgentWorkspaceIds.add(record.workspaceId);
      input.result.workspacesSkippedExisting = (input.result.workspacesSkippedExisting ?? 0) + 1;
      continue;
    }
    const resolvedCwd =
      prepared.resolvedCwd ?? (await resolvePathPreservingMissingTail(record.cwd));
    const matchedHostWs = hostByResolvedCwd.get(resolvedCwd);
    if (matchedHostWs) {
      // Fold same-cwd Dev workspace into the existing Host workspace rather than duplicating.
      input.staged.workspaceIdRemap.set(record.workspaceId, matchedHostWs.workspaceId);
      input.staged.validAgentWorkspaceIds.add(matchedHostWs.workspaceId);
      input.result.workspacesMatchedExisting = (input.result.workspacesMatchedExisting ?? 0) + 1;
      continue;
    }
    if (prepared.didRemap) input.result.cwdRemapped += 1;
    input.staged.workspaces.push(record);
    input.staged.validAgentWorkspaceIds.add(record.workspaceId);
    hostIds.add(record.workspaceId);
    hostByResolvedCwd.set(resolvedCwd, record);
    added += 1;
  }

  return { added, hadConflicts };
}

function planLabelsRegistry(input: {
  devItems: unknown[];
  hostItems: WorkspaceLabelDefinition[];
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  excludeSet: ReadonlySet<string>;
  recordExcluded: (key: string) => void;
  recordConflict: (key: string, detail: string) => void;
}): { added: number; hadConflicts: boolean } {
  const existingNames = new Set(input.hostItems.map((item) => item.name));
  let added = 0;
  let hadConflicts = false;

  for (let i = 0; i < input.devItems.length; i += 1) {
    const itemKey = `projects/workspace-labels.json[${i}]`;
    const parsed = WorkspaceLabelDefinitionSchema.safeParse(input.devItems[i]);
    if (!parsed.success) {
      const detail = `${itemKey}: invalid label definition`;
      if (isExcludedItem(input.excludeSet, itemKey, detail)) {
        input.recordExcluded(itemKey);
      } else {
        hadConflicts = true;
        input.recordConflict(itemKey, detail);
      }
      continue;
    }
    const record = parsed.data;
    if (existingNames.has(record.name)) {
      input.result.labelsSkippedExisting = (input.result.labelsSkippedExisting ?? 0) + 1;
      continue;
    }
    input.staged.labels.push(record);
    existingNames.add(record.name);
    added += 1;
  }

  return { added, hadConflicts };
}

export interface PlannedRegistryMigration {
  added: number;
  hadConflicts: boolean;
}

function recordExcludableRegistryError(input: {
  relPath: string;
  reason: string;
  excludeSet: ReadonlySet<string>;
  recordExcluded: (key: string) => void;
  recordConflict: (key: string, detail: string) => void;
}): PlannedRegistryMigration {
  const detail = `${input.relPath}: ${input.reason}`;
  if (isExcludedItem(input.excludeSet, input.relPath, detail)) {
    input.recordExcluded(input.relPath);
    return { added: 0, hadConflicts: false };
  }
  input.recordConflict(input.relPath, detail);
  return { added: 0, hadConflicts: true };
}

export async function planProjectRegistryMigration(input: {
  relPath: string;
  devRawBytes: Buffer;
  hostRawBytes?: Buffer;
  pathContext: ImportedPathValidationContext;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  excludeSet: ReadonlySet<string>;
  recordExcluded: (key: string) => void;
  recordConflict: (key: string, detail: string) => void;
}): Promise<PlannedRegistryMigration> {
  let devItems: unknown;
  try {
    devItems = JSON.parse(input.devRawBytes.toString("utf8"));
  } catch {
    return recordExcludableRegistryError({
      relPath: input.relPath,
      reason: "invalid JSON in Dev registry",
      excludeSet: input.excludeSet,
      recordExcluded: input.recordExcluded,
      recordConflict: input.recordConflict,
    });
  }
  if (!Array.isArray(devItems)) {
    return recordExcludableRegistryError({
      relPath: input.relPath,
      reason: "expected JSON array in Dev registry",
      excludeSet: input.excludeSet,
      recordExcluded: input.recordExcluded,
      recordConflict: input.recordConflict,
    });
  }

  let parsedHostRaw: unknown = [];
  if (input.hostRawBytes) {
    try {
      parsedHostRaw = JSON.parse(input.hostRawBytes.toString("utf8"));
    } catch {
      return recordExcludableRegistryError({
        relPath: input.relPath,
        reason: "existing Host registry is not valid JSON",
        excludeSet: input.excludeSet,
        recordExcluded: input.recordExcluded,
        recordConflict: input.recordConflict,
      });
    }
  }

  if (input.relPath === "projects/projects.json") {
    const hostParsed = z.array(PersistedProjectRecordSchema).safeParse(parsedHostRaw);
    if (!hostParsed.success) {
      return recordExcludableRegistryError({
        relPath: input.relPath,
        reason: "existing Host registry failed schema validation",
        excludeSet: input.excludeSet,
        recordExcluded: input.recordExcluded,
        recordConflict: input.recordConflict,
      });
    }
    return planProjectsRegistry({
      devItems,
      hostItems: hostParsed.data,
      pathContext: input.pathContext,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      remapPath: input.remapPath,
      staged: input.staged,
      result: input.result,
      excludeSet: input.excludeSet,
      recordExcluded: input.recordExcluded,
      recordConflict: input.recordConflict,
    });
  }

  if (input.relPath === "projects/workspaces.json") {
    const hostParsed = z.array(PersistedWorkspaceRecordSchema).safeParse(parsedHostRaw);
    if (!hostParsed.success) {
      return recordExcludableRegistryError({
        relPath: input.relPath,
        reason: "existing Host registry failed schema validation",
        excludeSet: input.excludeSet,
        recordExcluded: input.recordExcluded,
        recordConflict: input.recordConflict,
      });
    }
    return planWorkspacesRegistry({
      devItems,
      hostItems: hostParsed.data,
      pathContext: input.pathContext,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      remapPath: input.remapPath,
      staged: input.staged,
      result: input.result,
      excludeSet: input.excludeSet,
      recordExcluded: input.recordExcluded,
      recordConflict: input.recordConflict,
    });
  }

  const hostParsed = z.array(WorkspaceLabelDefinitionSchema).safeParse(parsedHostRaw);
  if (!hostParsed.success) {
    return recordExcludableRegistryError({
      relPath: input.relPath,
      reason: "existing Host registry failed schema validation",
      excludeSet: input.excludeSet,
      recordExcluded: input.recordExcluded,
      recordConflict: input.recordConflict,
    });
  }
  return planLabelsRegistry({
    devItems,
    hostItems: hostParsed.data,
    staged: input.staged,
    result: input.result,
    excludeSet: input.excludeSet,
    recordExcluded: input.recordExcluded,
    recordConflict: input.recordConflict,
  });
}
