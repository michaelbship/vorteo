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

export interface StagedRegistryImportState {
  projects: PersistedProjectRecord[];
  workspaces: PersistedWorkspaceRecord[];
  labels: WorkspaceLabelDefinition[];
  projectIdRemap: Map<string, string>;
  projectKeyRemap: Map<string, string>;
}

export function createStagedRegistryImportState(): StagedRegistryImportState {
  return {
    projects: [],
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

function prepareProjectCandidate(input: {
  raw: unknown;
  projectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  result: DevMigrationResult;
}): { candidateObj: unknown; didRemap: boolean; originalKey?: string } {
  if (!isRecordObject(input.raw)) return { candidateObj: input.raw, didRemap: false };
  let next: Record<string, unknown> = input.raw;
  let didRemap = false;
  if (typeof input.raw.rootPath === "string") {
    const mapped = input.remapPath(input.raw.rootPath, input.projectsRoot);
    if (mapped.remapped) {
      didRemap = true;
      next = { ...next, rootPath: mapped.cwd };
    } else if (isContainerLocalPath(input.raw.rootPath)) {
      input.result.unremappedPathsCount = (input.result.unremappedPathsCount ?? 0) + 1;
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
  return { candidateObj: next, didRemap, originalKey };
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
    const prepared = prepareProjectCandidate({
      raw,
      projectsRoot: input.projectsRoot,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      remapPath: input.remapPath,
      result: input.result,
    });
    const parsed = PersistedProjectRecordSchema.safeParse(prepared.candidateObj);
    if (!parsed.success) {
      hadConflicts = true;
      input.recordConflict(`projects/projects.json[${i}]: invalid project record`);
      continue;
    }
    const record = parsed.data;
    const matched = findMatchingProject(index, record);
    if (matched) {
      input.result.projectsMatchedExisting = (input.result.projectsMatchedExisting ?? 0) + 1;
      if (matched.projectId !== record.projectId) {
        input.staged.projectIdRemap.set(record.projectId, matched.projectId);
      }
      if (
        prepared.originalKey &&
        matched.projectKey &&
        matched.projectKey !== prepared.originalKey
      ) {
        input.staged.projectKeyRemap.set(prepared.originalKey, matched.projectKey);
      }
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
}): { candidateObj: unknown; didRemap: boolean } {
  if (!isRecordObject(input.raw)) return { candidateObj: input.raw, didRemap: false };
  let next: Record<string, unknown> = input.raw;
  let didRemap = false;
  if (typeof input.raw.cwd === "string") {
    const mapped = input.remapPath(input.raw.cwd, input.projectsRoot);
    if (mapped.remapped) {
      didRemap = true;
      next = { ...next, cwd: mapped.cwd };
    } else if (isContainerLocalPath(input.raw.cwd)) {
      input.result.unremappedPathsCount = (input.result.unremappedPathsCount ?? 0) + 1;
    }
  }
  if (typeof input.raw.projectId === "string") {
    const mappedProjectId = input.staged.projectIdRemap.get(input.raw.projectId);
    if (mappedProjectId) {
      next = { ...next, projectId: mappedProjectId };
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
      next = {
        ...next,
        projectMembership: { ...input.raw.projectMembership, key: mappedKey },
      };
    }
  }
  return { candidateObj: next, didRemap };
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
    const prepared = prepareWorkspaceCandidate({
      raw,
      projectsRoot: input.projectsRoot,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      remapPath: input.remapPath,
      staged: input.staged,
      result: input.result,
    });
    const parsed = PersistedWorkspaceRecordSchema.safeParse(prepared.candidateObj);
    if (!parsed.success) {
      hadConflicts = true;
      input.recordConflict(`projects/workspaces.json[${i}]: invalid workspace record`);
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
  recordConflict: (detail: string) => void;
}): { added: number; hadConflicts: boolean } {
  const existingNames = new Set(input.hostItems.map((item) => item.name));
  let added = 0;
  let hadConflicts = false;

  for (let i = 0; i < input.devItems.length; i += 1) {
    const parsed = WorkspaceLabelDefinitionSchema.safeParse(input.devItems[i]);
    if (!parsed.success) {
      hadConflicts = true;
      input.recordConflict(`projects/workspace-labels.json[${i}]: invalid label definition`);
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
  recordConflict: (detail: string) => void;
}): PlannedRegistryMigration {
  let devItems: unknown;
  try {
    devItems = JSON.parse(input.devRawBytes.toString("utf8"));
  } catch {
    input.recordConflict(`${input.relPath}: invalid JSON in Dev registry`);
    return { added: 0, hadConflicts: true };
  }
  if (!Array.isArray(devItems)) {
    input.recordConflict(`${input.relPath}: expected JSON array in Dev registry`);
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
    recordConflict: input.recordConflict,
  });
}
