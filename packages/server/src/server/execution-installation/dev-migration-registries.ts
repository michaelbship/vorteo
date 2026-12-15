import type { DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { WorkspaceLabelDefinitionSchema } from "@getpaseo/protocol/messages";
import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import path from "node:path";
import { z } from "zod";
import {
  PersistedProjectRecordSchema,
  PersistedWorkspaceRecordSchema,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
} from "../workspace-registry.js";
import { DevEnvironmentConflict } from "./dev-environment-state.js";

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
}

export function createStagedRegistryImportState(): StagedRegistryImportState {
  return {
    projects: [],
    workspaces: [],
    labels: [],
    projectIdRemap: new Map(),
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

interface ProjectIndex {
  byId: Map<string, PersistedProjectRecord>;
  byKey: Map<string, PersistedProjectRecord>;
  byRoot: Map<string, PersistedProjectRecord>;
}

function indexProjects(items: readonly PersistedProjectRecord[]): ProjectIndex {
  const index: ProjectIndex = { byId: new Map(), byKey: new Map(), byRoot: new Map() };
  for (const item of items) {
    index.byId.set(item.projectId, item);
    if (item.projectKey) index.byKey.set(item.projectKey, item);
    index.byRoot.set(item.rootPath, item);
  }
  return index;
}

function findMatchingProject(
  index: ProjectIndex,
  candidate: PersistedProjectRecord,
): PersistedProjectRecord | undefined {
  return (
    index.byId.get(candidate.projectId) ??
    (candidate.projectKey ? index.byKey.get(candidate.projectKey) : undefined) ??
    index.byRoot.get(candidate.rootPath)
  );
}

function addProjectToIndex(index: ProjectIndex, item: PersistedProjectRecord): void {
  index.byId.set(item.projectId, item);
  if (item.projectKey) index.byKey.set(item.projectKey, item);
  index.byRoot.set(item.rootPath, item);
}

function planProjectsRegistry(input: {
  devItems: unknown[];
  hostItems: PersistedProjectRecord[];
  projectsRoot?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  recordConflict: (detail: string) => void;
}): { requiredIds: string[]; added: number; hadConflicts: boolean } {
  const index = indexProjects(input.hostItems);
  const requiredIds: string[] = [];
  let added = 0;
  let hadConflicts = false;

  for (let i = 0; i < input.devItems.length; i += 1) {
    const raw = input.devItems[i];
    if (isRecordObject(raw) && raw.systemProject != null) {
      input.result.systemEntriesSkipped = (input.result.systemEntriesSkipped ?? 0) + 1;
      continue;
    }
    let candidateObj: unknown = raw;
    let didRemap = false;
    if (isRecordObject(raw) && typeof raw.rootPath === "string") {
      const mapped = input.remapPath(raw.rootPath, input.projectsRoot);
      if (mapped.remapped) {
        didRemap = true;
        candidateObj = { ...raw, rootPath: mapped.cwd };
      } else if (isContainerLocalPath(raw.rootPath)) {
        input.result.unremappedPathsCount = (input.result.unremappedPathsCount ?? 0) + 1;
      }
    }
    const parsed = PersistedProjectRecordSchema.safeParse(candidateObj);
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
      requiredIds.push(matched.projectId);
      continue;
    }
    if (didRemap) input.result.cwdRemapped += 1;
    input.staged.projects.push(record);
    addProjectToIndex(index, record);
    requiredIds.push(record.projectId);
    added += 1;
  }

  return { requiredIds, added, hadConflicts };
}

function planWorkspacesRegistry(input: {
  devItems: unknown[];
  hostItems: PersistedWorkspaceRecord[];
  projectsRoot?: string;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  recordConflict: (detail: string) => void;
}): { requiredIds: string[]; added: number; hadConflicts: boolean } {
  const hostIds = new Set(input.hostItems.map((item) => item.workspaceId));
  const hostCwds = new Set(input.hostItems.map((item) => item.cwd));
  const requiredIds: string[] = [];
  let added = 0;
  let hadConflicts = false;

  for (let i = 0; i < input.devItems.length; i += 1) {
    const raw = input.devItems[i];
    if (isRecordObject(raw) && raw.systemMembership != null) {
      input.result.systemEntriesSkipped = (input.result.systemEntriesSkipped ?? 0) + 1;
      continue;
    }
    let candidateObj: unknown = raw;
    let didRemap = false;
    if (isRecordObject(raw)) {
      let next: Record<string, unknown> = raw;
      if (typeof raw.cwd === "string") {
        const mapped = input.remapPath(raw.cwd, input.projectsRoot);
        if (mapped.remapped) {
          didRemap = true;
          next = { ...next, cwd: mapped.cwd };
        } else if (isContainerLocalPath(raw.cwd)) {
          input.result.unremappedPathsCount = (input.result.unremappedPathsCount ?? 0) + 1;
        }
      }
      if (typeof raw.projectId === "string") {
        const mappedProjectId = input.staged.projectIdRemap.get(raw.projectId);
        if (mappedProjectId) {
          next = { ...next, projectId: mappedProjectId };
        }
      }
      candidateObj = next;
    }
    const parsed = PersistedWorkspaceRecordSchema.safeParse(candidateObj);
    if (!parsed.success) {
      hadConflicts = true;
      input.recordConflict(`projects/workspaces.json[${i}]: invalid workspace record`);
      continue;
    }
    const record = parsed.data;
    if (hostIds.has(record.workspaceId)) {
      input.result.workspacesSkippedExisting = (input.result.workspacesSkippedExisting ?? 0) + 1;
      requiredIds.push(record.workspaceId);
      continue;
    }
    if (hostCwds.has(record.cwd)) {
      input.result.workspacesSkippedExisting = (input.result.workspacesSkippedExisting ?? 0) + 1;
    }
    if (didRemap) input.result.cwdRemapped += 1;
    input.staged.workspaces.push(record);
    hostIds.add(record.workspaceId);
    hostCwds.add(record.cwd);
    requiredIds.push(record.workspaceId);
    added += 1;
  }

  return { requiredIds, added, hadConflicts };
}

function planLabelsRegistry(input: {
  devItems: unknown[];
  hostItems: WorkspaceLabelDefinition[];
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  recordConflict: (detail: string) => void;
}): { requiredIds: string[]; added: number; hadConflicts: boolean } {
  const existingNames = new Set(input.hostItems.map((item) => item.name));
  const requiredIds: string[] = [];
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
      requiredIds.push(record.name);
      continue;
    }
    input.staged.labels.push(record);
    existingNames.add(record.name);
    requiredIds.push(record.name);
    added += 1;
  }

  return { requiredIds, added, hadConflicts };
}

export interface PlannedRegistryMigration {
  requiredIds: string[];
  added: number;
  hadConflicts: boolean;
}

export function planProjectRegistryMigration(input: {
  relPath: string;
  devRawBytes: Buffer;
  hostRawBytes?: Buffer;
  projectsRoot?: string;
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
    return { requiredIds: [], added: 0, hadConflicts: true };
  }
  if (!Array.isArray(devItems)) {
    input.recordConflict(`${input.relPath}: expected JSON array in Dev registry`);
    return { requiredIds: [], added: 0, hadConflicts: true };
  }

  let parsedHostRaw: unknown = [];
  if (input.hostRawBytes) {
    try {
      parsedHostRaw = JSON.parse(input.hostRawBytes.toString("utf8"));
    } catch {
      input.recordConflict(`${input.relPath}: existing Host registry is not valid JSON`);
      return { requiredIds: [], added: 0, hadConflicts: true };
    }
  }

  if (input.relPath === "projects/projects.json") {
    const hostParsed = z.array(PersistedProjectRecordSchema).safeParse(parsedHostRaw);
    if (!hostParsed.success) {
      input.recordConflict(`${input.relPath}: existing Host registry failed schema validation`);
      return { requiredIds: [], added: 0, hadConflicts: true };
    }
    return planProjectsRegistry({
      devItems,
      hostItems: hostParsed.data,
      projectsRoot: input.projectsRoot,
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
      return { requiredIds: [], added: 0, hadConflicts: true };
    }
    return planWorkspacesRegistry({
      devItems,
      hostItems: hostParsed.data,
      projectsRoot: input.projectsRoot,
      remapPath: input.remapPath,
      staged: input.staged,
      result: input.result,
      recordConflict: input.recordConflict,
    });
  }

  const hostParsed = z.array(WorkspaceLabelDefinitionSchema).safeParse(parsedHostRaw);
  if (!hostParsed.success) {
    input.recordConflict(`${input.relPath}: existing Host registry failed schema validation`);
    return { requiredIds: [], added: 0, hadConflicts: true };
  }
  return planLabelsRegistry({
    devItems,
    hostItems: hostParsed.data,
    staged: input.staged,
    result: input.result,
    recordConflict: input.recordConflict,
  });
}

export function verifyHostRegistryContainment(input: {
  relPath: string;
  requiredIds: readonly string[];
  hostBytes: Buffer;
}): void {
  if (input.requiredIds.length === 0) return;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(input.hostBytes.toString("utf8"));
  } catch {
    throw new DevEnvironmentConflict(
      `Host registry ${input.relPath} is corrupt; reconcile and re-run migration before cutover.`,
    );
  }

  if (input.relPath === "projects/projects.json") {
    const host = z.array(PersistedProjectRecordSchema).safeParse(parsedJson);
    if (!host.success) {
      throw new DevEnvironmentConflict(
        `Host registry ${input.relPath} failed schema validation; reconcile before cutover.`,
      );
    }
    const ids = new Set(host.data.map((item) => item.projectId));
    const missing = input.requiredIds.filter((id) => !ids.has(id));
    if (missing.length > 0) {
      throw new DevEnvironmentConflict(
        `Host registry ${input.relPath} is missing migrated project(s) (${missing.slice(0, 5).join(", ")}); restart Host or re-run migration before cutover.`,
      );
    }
    return;
  }

  if (input.relPath === "projects/workspaces.json") {
    const host = z.array(PersistedWorkspaceRecordSchema).safeParse(parsedJson);
    if (!host.success) {
      throw new DevEnvironmentConflict(
        `Host registry ${input.relPath} failed schema validation; reconcile before cutover.`,
      );
    }
    const ids = new Set(host.data.map((item) => item.workspaceId));
    const missing = input.requiredIds.filter((id) => !ids.has(id));
    if (missing.length > 0) {
      throw new DevEnvironmentConflict(
        `Host registry ${input.relPath} is missing migrated workspace(s) (${missing.slice(0, 5).join(", ")}); restart Host or re-run migration before cutover.`,
      );
    }
    return;
  }

  const host = z.array(WorkspaceLabelDefinitionSchema).safeParse(parsedJson);
  if (!host.success) {
    throw new DevEnvironmentConflict(
      `Host registry ${input.relPath} failed schema validation; reconcile before cutover.`,
    );
  }
  const names = new Set(host.data.map((item) => item.name));
  const missing = input.requiredIds.filter((name) => !names.has(name));
  if (missing.length > 0) {
    throw new DevEnvironmentConflict(
      `Host registry ${input.relPath} is missing migrated label(s) (${missing.slice(0, 5).join(", ")}); restart Host or re-run migration before cutover.`,
    );
  }
}
