import type { DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { WorkspaceLabelDefinitionSchema } from "@getpaseo/protocol/messages";
import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import path from "node:path";
import { z } from "zod";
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

export const MERGEABLE_PROJECT_REGISTRIES = new Set([
  "projects/projects.json",
  "projects/workspaces.json",
  "projects/workspace-labels.json",
]);

const CONTAINER_LOCAL_PREFIXES = ["/workspace", "/home/paseo/projects", "/home/paseo"] as const;
const WORKSPACE_PATH_FIELDS = ["cwd", "worktreeRoot", "mainRepoRoot"] as const;

export interface StagedRegistryImportState {
  projects: PersistedProjectRecord[];
  projectKeyBackfills: Array<{ projectId: string; previousKey: string }>;
  workspaces: PersistedWorkspaceRecord[];
  labels: WorkspaceLabelDefinition[];
  projectIdRemap: Map<string, string>;
  projectKeyRemap: Map<string, string>;
}

export function createStagedRegistryImportState(): StagedRegistryImportState {
  return {
    projects: [],
    projectKeyBackfills: [],
    workspaces: [],
    labels: [],
    projectIdRemap: new Map(),
    projectKeyRemap: new Map(),
  };
}

export function isContainerLocalPath(rawPath: string): boolean {
  if (!rawPath.startsWith("/") || rawPath.includes("\0")) return false;
  const normalized = path.posix.normalize(rawPath);
  return CONTAINER_LOCAL_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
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

export function isWithinProjectsRoot(rawPath: string, projectsRoot?: string): boolean {
  if (!projectsRoot || !rawPath.startsWith("/") || rawPath.includes("\0")) return false;
  const resolved = path.resolve(rawPath);
  const rel = path.relative(projectsRoot, resolved);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function sanitizeAndRemapPathField(input: {
  rawPath: string;
  field: string;
  projectsRoot?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  result: DevMigrationResult;
}): { ok: true; value: string; remapped: boolean } | { ok: false; reason: string } {
  const mapped = input.remapPath(input.rawPath, input.projectsRoot);
  if (mapped.remapped) {
    return { ok: true, value: mapped.cwd, remapped: true };
  }
  if (isWithinProjectsRoot(input.rawPath, input.projectsRoot)) {
    return { ok: true, value: path.resolve(input.rawPath), remapped: false };
  }
  if (isContainerLocalPath(input.rawPath)) {
    input.result.unremappedPathsCount = (input.result.unremappedPathsCount ?? 0) + 1;
    return { ok: true, value: input.rawPath, remapped: false };
  }
  if (input.rawPath.startsWith("/")) {
    return {
      ok: false,
      reason: `non-container absolute ${input.field} (${input.rawPath})`,
    };
  }
  return { ok: true, value: input.rawPath, remapped: false };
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

function prepareProjectCandidate(input: {
  raw: unknown;
  projectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  result: DevMigrationResult;
}):
  | { ok: true; candidateObj: unknown; didRemap: boolean; originalKey?: string }
  | { ok: false; reason: string } {
  if (!isRecordObject(input.raw)) return { ok: true, candidateObj: input.raw, didRemap: false };
  let next = stripDaemonOwnedProjectFields(input.raw);
  let didRemap = false;
  if (typeof input.raw.rootPath === "string") {
    const pathRes = sanitizeAndRemapPathField({
      rawPath: input.raw.rootPath,
      field: "rootPath",
      projectsRoot: input.projectsRoot,
      remapPath: input.remapPath,
      result: input.result,
    });
    if (!pathRes.ok) return pathRes;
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
      projectsRoot: input.projectsRoot,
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

function planProjectsRegistry(input: {
  devItems: unknown[];
  hostItems: PersistedProjectRecord[];
  projectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  excludeSet: ReadonlySet<string>;
  recordExcluded: (key: string) => void;
  recordConflict: (detail: string) => void;
}): { added: number; hadConflicts: boolean } {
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
    const prepared = prepareProjectCandidate({
      raw,
      projectsRoot: input.projectsRoot,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      remapPath: input.remapPath,
      result: input.result,
    });
    if (!prepared.ok) {
      const detail = `${itemKey}: ${prepared.reason}`;
      if (isExcludedItem(input.excludeSet, itemKey, detail)) {
        input.recordExcluded(detail);
      } else {
        hadConflicts = true;
        input.recordConflict(detail);
      }
      continue;
    }
    const parsed = PersistedProjectRecordSchema.safeParse(prepared.candidateObj);
    if (!parsed.success) {
      const detail = `${itemKey}: invalid project record`;
      if (isExcludedItem(input.excludeSet, itemKey, detail)) {
        input.recordExcluded(detail);
      } else {
        hadConflicts = true;
        input.recordConflict(detail);
      }
      continue;
    }
    const record = parsed.data;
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

function prepareWorkspaceCandidate(input: {
  raw: unknown;
  projectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
}): { ok: true; candidateObj: unknown; didRemap: boolean } | { ok: false; reason: string } {
  if (!isRecordObject(input.raw)) return { ok: true, candidateObj: input.raw, didRemap: false };
  const next = stripDaemonOwnedWorkspaceFields(input.raw);
  let didRemap = false;
  for (const field of WORKSPACE_PATH_FIELDS) {
    const rawVal = input.raw[field];
    if (typeof rawVal !== "string") continue;
    const pathRes = sanitizeAndRemapPathField({
      rawPath: rawVal,
      field,
      projectsRoot: input.projectsRoot,
      remapPath: input.remapPath,
      result: input.result,
    });
    if (!pathRes.ok) return pathRes;
    if (pathRes.remapped) {
      if (field === "cwd") didRemap = true;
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
        projectsRoot: input.projectsRoot,
        remapPath: input.remapPath,
      }).key;
    if (mappedKey !== oldKey) {
      next.projectMembership = { ...input.raw.projectMembership, key: mappedKey };
    }
  }
  return { ok: true, candidateObj: next, didRemap };
}

function planWorkspacesRegistry(input: {
  devItems: unknown[];
  hostItems: PersistedWorkspaceRecord[];
  projectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  excludeSet: ReadonlySet<string>;
  recordExcluded: (key: string) => void;
  recordConflict: (detail: string) => void;
}): { added: number; hadConflicts: boolean } {
  const hostIds = new Set(input.hostItems.map((item) => item.workspaceId));
  const hostCwds = new Set(input.hostItems.map((item) => item.cwd));
  let added = 0;
  let hadConflicts = false;

  for (let i = 0; i < input.devItems.length; i += 1) {
    const raw = input.devItems[i];
    if (isRecordObject(raw) && raw.systemMembership != null) {
      input.result.systemEntriesSkipped = (input.result.systemEntriesSkipped ?? 0) + 1;
      continue;
    }
    const itemKey = `projects/workspaces.json[${i}]`;
    const prepared = prepareWorkspaceCandidate({
      raw,
      projectsRoot: input.projectsRoot,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      remapPath: input.remapPath,
      staged: input.staged,
      result: input.result,
    });
    if (!prepared.ok) {
      const detail = `${itemKey}: ${prepared.reason}`;
      if (isExcludedItem(input.excludeSet, itemKey, detail)) {
        input.recordExcluded(detail);
      } else {
        hadConflicts = true;
        input.recordConflict(detail);
      }
      continue;
    }
    const parsed = PersistedWorkspaceRecordSchema.safeParse(prepared.candidateObj);
    if (!parsed.success) {
      const detail = `${itemKey}: invalid workspace record`;
      if (isExcludedItem(input.excludeSet, itemKey, detail)) {
        input.recordExcluded(detail);
      } else {
        hadConflicts = true;
        input.recordConflict(detail);
      }
      continue;
    }
    const record = parsed.data;
    if (hostIds.has(record.workspaceId)) {
      input.result.workspacesSkippedExisting = (input.result.workspacesSkippedExisting ?? 0) + 1;
      continue;
    }
    if (hostCwds.has(record.cwd)) {
      input.result.workspacesDuplicateCwd = (input.result.workspacesDuplicateCwd ?? 0) + 1;
    }
    if (prepared.didRemap) input.result.cwdRemapped += 1;
    input.staged.workspaces.push(record);
    hostIds.add(record.workspaceId);
    hostCwds.add(record.cwd);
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
  recordConflict: (detail: string) => void;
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
        input.recordExcluded(detail);
      } else {
        hadConflicts = true;
        input.recordConflict(detail);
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

export function planProjectRegistryMigration(input: {
  relPath: string;
  devRawBytes: Buffer;
  hostRawBytes?: Buffer;
  projectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  excludeSet: ReadonlySet<string>;
  recordExcluded: (key: string) => void;
  recordConflict: (detail: string) => void;
}): PlannedRegistryMigration {
  let devItems: unknown;
  try {
    devItems = JSON.parse(input.devRawBytes.toString("utf8"));
  } catch {
    const detail = `${input.relPath}: invalid JSON in Dev registry`;
    if (isExcludedItem(input.excludeSet, input.relPath, detail)) {
      input.recordExcluded(detail);
      return { added: 0, hadConflicts: false };
    }
    input.recordConflict(detail);
    return { added: 0, hadConflicts: true };
  }
  if (!Array.isArray(devItems)) {
    const detail = `${input.relPath}: expected JSON array in Dev registry`;
    if (isExcludedItem(input.excludeSet, input.relPath, detail)) {
      input.recordExcluded(detail);
      return { added: 0, hadConflicts: false };
    }
    input.recordConflict(detail);
    return { added: 0, hadConflicts: true };
  }

  let parsedHostRaw: unknown = [];
  if (input.hostRawBytes) {
    try {
      parsedHostRaw = JSON.parse(input.hostRawBytes.toString("utf8"));
    } catch {
      input.recordConflict(`${input.relPath}: existing Host registry is not valid JSON`);
      return { added: 0, hadConflicts: true };
    }
  }

  if (input.relPath === "projects/projects.json") {
    const hostParsed = z.array(PersistedProjectRecordSchema).safeParse(parsedHostRaw);
    if (!hostParsed.success) {
      input.recordConflict(`${input.relPath}: existing Host registry failed schema validation`);
      return { added: 0, hadConflicts: true };
    }
    return planProjectsRegistry({
      devItems,
      hostItems: hostParsed.data,
      projectsRoot: input.projectsRoot,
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
      input.recordConflict(`${input.relPath}: existing Host registry failed schema validation`);
      return { added: 0, hadConflicts: true };
    }
    return planWorkspacesRegistry({
      devItems,
      hostItems: hostParsed.data,
      projectsRoot: input.projectsRoot,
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
    input.recordConflict(`${input.relPath}: existing Host registry failed schema validation`);
    return { added: 0, hadConflicts: true };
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
