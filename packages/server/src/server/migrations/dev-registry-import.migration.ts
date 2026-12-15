import { WorkspaceLabelDefinitionSchema } from "@getpaseo/protocol/messages";
import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import { lstat, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { writeJsonFileAtomic } from "../atomic-file.js";
import {
  PersistedProjectRecordSchema,
  PersistedWorkspaceRecordSchema,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
} from "../workspace-registry.js";

export const DEV_REGISTRY_IMPORT_FILENAME = "dev-migration-import.json";

export const DevRegistryImportSchema = z.object({
  version: z.literal(1),
  importId: z.string().min(1),
  sourceDigest: z.string().min(1),
  backupDir: z.string().optional(),
  projects: z.array(PersistedProjectRecordSchema),
  workspaces: z.array(PersistedWorkspaceRecordSchema),
  labels: z.array(WorkspaceLabelDefinitionSchema),
});
export type DevRegistryImportPayload = z.infer<typeof DevRegistryImportSchema>;

export interface DevRegistryImportResult {
  applied: boolean;
  projectsAdded: number;
  workspacesAdded: number;
  labelsAdded: number;
}

async function readRegularFileIfExists(filePath: string): Promise<string | undefined> {
  let st;
  try {
    st = await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (!st.isFile() || st.isSymbolicLink()) {
    throw new Error(`Refusing non-regular registry file: ${filePath}`);
  }
  return readFile(filePath, "utf8");
}

async function backupHostRegistryFile(input: {
  paseoHome: string;
  fileName: string;
  rawContent: string;
  backupDir?: string;
}): Promise<void> {
  const targetDir = input.backupDir
    ? path.join(input.backupDir, "host-pre-merge", "paseo", "projects")
    : path.join(input.paseoHome, "projects", "backups");
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  const backupPath = input.backupDir
    ? path.join(targetDir, input.fileName)
    : path.join(targetDir, `${input.fileName}.before-dev-import-${Date.now()}`);
  await writeJsonFileAtomic(backupPath, JSON.parse(input.rawContent));
}

async function mergeImportedProjects(input: {
  paseoHome: string;
  incoming: readonly PersistedProjectRecord[];
  backupDir?: string;
}): Promise<{ added: number; projectIdRemap: Map<string, string> }> {
  const projectIdRemap = new Map<string, string>();
  if (input.incoming.length === 0) return { added: 0, projectIdRemap };

  const projectsFile = path.join(input.paseoHome, "projects", "projects.json");
  const existingRaw = await readRegularFileIfExists(projectsFile);
  const existing = existingRaw
    ? z.array(PersistedProjectRecordSchema).parse(JSON.parse(existingRaw))
    : [];

  const byId = new Map<string, PersistedProjectRecord>();
  const byKey = new Map<string, PersistedProjectRecord>();
  const byRoot = new Map<string, PersistedProjectRecord>();
  for (const item of existing) {
    byId.set(item.projectId, item);
    if (item.projectKey) byKey.set(item.projectKey, item);
    byRoot.set(item.rootPath, item);
  }

  const merged = [...existing];
  let added = 0;
  for (const candidate of input.incoming) {
    if (candidate.systemProject != null) continue;
    const matched =
      byId.get(candidate.projectId) ??
      (candidate.projectKey ? byKey.get(candidate.projectKey) : undefined) ??
      byRoot.get(candidate.rootPath);
    if (matched) {
      if (matched.projectId !== candidate.projectId) {
        projectIdRemap.set(candidate.projectId, matched.projectId);
      }
      continue;
    }
    merged.push(candidate);
    byId.set(candidate.projectId, candidate);
    if (candidate.projectKey) byKey.set(candidate.projectKey, candidate);
    byRoot.set(candidate.rootPath, candidate);
    added += 1;
  }

  if (added > 0) {
    if (existingRaw !== undefined) {
      await backupHostRegistryFile({
        paseoHome: input.paseoHome,
        fileName: "projects.json",
        rawContent: existingRaw,
        backupDir: input.backupDir,
      });
    }
    await writeJsonFileAtomic(projectsFile, merged);
  }
  return { added, projectIdRemap };
}

async function mergeImportedWorkspaces(input: {
  paseoHome: string;
  incoming: readonly PersistedWorkspaceRecord[];
  projectIdRemap: ReadonlyMap<string, string>;
  backupDir?: string;
}): Promise<number> {
  if (input.incoming.length === 0) return 0;

  const workspacesFile = path.join(input.paseoHome, "projects", "workspaces.json");
  const existingRaw = await readRegularFileIfExists(workspacesFile);
  const existing = existingRaw
    ? z.array(PersistedWorkspaceRecordSchema).parse(JSON.parse(existingRaw))
    : [];

  const existingIds = new Set(existing.map((item) => item.workspaceId));
  const merged = [...existing];
  let added = 0;
  for (const candidate of input.incoming) {
    if (candidate.systemMembership != null) continue;
    if (existingIds.has(candidate.workspaceId)) continue;
    const remappedProjectId = input.projectIdRemap.get(candidate.projectId);
    const next = remappedProjectId ? { ...candidate, projectId: remappedProjectId } : candidate;
    merged.push(next);
    existingIds.add(next.workspaceId);
    added += 1;
  }

  if (added > 0) {
    if (existingRaw !== undefined) {
      await backupHostRegistryFile({
        paseoHome: input.paseoHome,
        fileName: "workspaces.json",
        rawContent: existingRaw,
        backupDir: input.backupDir,
      });
    }
    await writeJsonFileAtomic(workspacesFile, merged);
  }
  return added;
}

async function mergeImportedLabels(input: {
  paseoHome: string;
  incoming: readonly WorkspaceLabelDefinition[];
  backupDir?: string;
}): Promise<number> {
  if (input.incoming.length === 0) return 0;

  const labelsFile = path.join(input.paseoHome, "projects", "workspace-labels.json");
  const existingRaw = await readRegularFileIfExists(labelsFile);
  const existing = existingRaw
    ? z.array(WorkspaceLabelDefinitionSchema).parse(JSON.parse(existingRaw))
    : [];

  const existingNames = new Set(existing.map((item) => item.name));
  const merged = [...existing];
  let added = 0;
  for (const candidate of input.incoming) {
    if (existingNames.has(candidate.name)) continue;
    merged.push(candidate);
    existingNames.add(candidate.name);
    added += 1;
  }

  if (added > 0) {
    if (existingRaw !== undefined) {
      await backupHostRegistryFile({
        paseoHome: input.paseoHome,
        fileName: "workspace-labels.json",
        rawContent: existingRaw,
        backupDir: input.backupDir,
      });
    }
    await writeJsonFileAtomic(labelsFile, merged);
  }
  return added;
}

/**
 * Applies any validated Dev-container registry import staged by the installation coordinator
 * before the Host daemon loads its in-memory project, workspace, and label caches.
 */
export async function applyPendingDevRegistryImport(
  paseoHome: string,
  logger?: Logger,
): Promise<DevRegistryImportResult> {
  const importPath = path.join(paseoHome, "projects", DEV_REGISTRY_IMPORT_FILENAME);
  const raw = await readRegularFileIfExists(importPath);
  if (raw === undefined) {
    return { applied: false, projectsAdded: 0, workspacesAdded: 0, labelsAdded: 0 };
  }

  const payload = DevRegistryImportSchema.parse(JSON.parse(raw));
  const { added: projectsAdded, projectIdRemap } = await mergeImportedProjects({
    paseoHome,
    incoming: payload.projects,
    backupDir: payload.backupDir,
  });
  const workspacesAdded = await mergeImportedWorkspaces({
    paseoHome,
    incoming: payload.workspaces,
    projectIdRemap,
    backupDir: payload.backupDir,
  });
  const labelsAdded = await mergeImportedLabels({
    paseoHome,
    incoming: payload.labels,
    backupDir: payload.backupDir,
  });

  await rm(importPath, { force: true });
  logger?.info(
    { importId: payload.importId, projectsAdded, workspacesAdded, labelsAdded },
    "Applied staged Dev migration registry import on Host startup",
  );
  return { applied: true, projectsAdded, workspacesAdded, labelsAdded };
}
