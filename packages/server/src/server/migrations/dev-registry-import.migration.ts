import { WorkspaceLabelDefinitionSchema } from "@getpaseo/protocol/messages";
import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import { constants as fsConstants } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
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
export const DEV_REGISTRY_IMPORT_RECEIPT_FILENAME = "dev-migration-import.receipt.json";
const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 4 * 1024 * 1024;

export const DevRegistryImportSchema = z.object({
  version: z.literal(1),
  importId: z.uuid(),
  sourceDigest: z.string().min(1),
  projects: z.array(PersistedProjectRecordSchema),
  projectKeyBackfills: z
    .array(z.object({ projectId: z.string().min(1), previousKey: z.string().min(1) }))
    .optional(),
  workspaces: z.array(PersistedWorkspaceRecordSchema),
  labels: z.array(WorkspaceLabelDefinitionSchema),
});
export type DevRegistryImportPayload = z.infer<typeof DevRegistryImportSchema>;

export const DevRegistryImportReceiptSchema = z.discriminatedUnion("status", [
  z.object({
    version: z.literal(1),
    status: z.literal("applied"),
    importId: z.uuid(),
    sourceDigest: z.string().min(1),
    appliedAt: z.string(),
    projectIdMap: z.record(z.string(), z.string()),
    projectsAdded: z.number().int().nonnegative(),
    workspacesAdded: z.number().int().nonnegative(),
    labelsAdded: z.number().int().nonnegative(),
  }),
  z.object({
    version: z.literal(1),
    status: z.literal("failed"),
    importId: z.string().optional(),
    sourceDigest: z.string().optional(),
    failedAt: z.string(),
    error: z.string(),
    quarantinedFile: z.string().optional(),
  }),
]);
export type DevRegistryImportReceipt = z.infer<typeof DevRegistryImportReceiptSchema>;

export interface DevRegistryImportResult {
  applied: boolean;
  projectsAdded: number;
  workspacesAdded: number;
  labelsAdded: number;
  error?: string;
}

export interface DevRegistryImportStatus {
  pendingFileExists: boolean;
  receipt?: DevRegistryImportReceipt;
}

export interface ProjectIndex {
  byId: Map<string, PersistedProjectRecord>;
  activeByKey: Map<string, PersistedProjectRecord>;
  activeByRoot: Map<string, PersistedProjectRecord>;
  archivedByKey: Map<string, PersistedProjectRecord>;
  archivedByRoot: Map<string, PersistedProjectRecord>;
}

export function addProjectToIndex(index: ProjectIndex, item: PersistedProjectRecord): void {
  if (!index.byId.has(item.projectId)) {
    index.byId.set(item.projectId, item);
  }
  if (item.archivedAt === null) {
    if (item.projectKey && !index.activeByKey.has(item.projectKey)) {
      index.activeByKey.set(item.projectKey, item);
    }
    if (!index.activeByRoot.has(item.rootPath)) {
      index.activeByRoot.set(item.rootPath, item);
    }
    return;
  }
  if (item.projectKey && !index.archivedByKey.has(item.projectKey)) {
    index.archivedByKey.set(item.projectKey, item);
  }
  if (!index.archivedByRoot.has(item.rootPath)) {
    index.archivedByRoot.set(item.rootPath, item);
  }
}

export function indexProjects(items: readonly PersistedProjectRecord[]): ProjectIndex {
  const index: ProjectIndex = {
    byId: new Map(),
    activeByKey: new Map(),
    activeByRoot: new Map(),
    archivedByKey: new Map(),
    archivedByRoot: new Map(),
  };
  for (const item of items) {
    addProjectToIndex(index, item);
  }
  return index;
}

export function findMatchingProject(
  index: ProjectIndex,
  candidate: PersistedProjectRecord,
): PersistedProjectRecord | undefined {
  const byId = index.byId.get(candidate.projectId);
  if (byId) return byId;
  const activeMatch =
    (candidate.projectKey ? index.activeByKey.get(candidate.projectKey) : undefined) ??
    index.activeByRoot.get(candidate.rootPath);
  if (activeMatch) return activeMatch;
  if (candidate.archivedAt === null) return undefined;
  return (
    (candidate.projectKey ? index.archivedByKey.get(candidate.projectKey) : undefined) ??
    index.archivedByRoot.get(candidate.rootPath)
  );
}

type CappedReadResult =
  | { kind: "ok"; content: string }
  | { kind: "missing" }
  | { kind: "symlink" }
  | { kind: "non-regular" }
  | { kind: "too-large" };

async function readRegularFileCapped(
  filePath: string,
  maxBytes: number,
): Promise<CappedReadResult> {
  let fh;
  try {
    fh = await open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { kind: "missing" };
    if (code === "ELOOP") return { kind: "symlink" };
    throw error;
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) return { kind: "non-regular" };
    if (st.size > maxBytes) return { kind: "too-large" };
    const chunks: Buffer[] = [];
    let total = 0;
    const chunkBuf = Buffer.allocUnsafe(65_536);
    while (true) {
      const { bytesRead } = await fh.read(chunkBuf, 0, chunkBuf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) return { kind: "too-large" };
      chunks.push(Buffer.from(chunkBuf.subarray(0, bytesRead)));
    }
    return { kind: "ok", content: Buffer.concat(chunks, total).toString("utf8") };
  } finally {
    await fh.close().catch(() => {});
  }
}

async function readExistingRegistryOrThrow(filePath: string): Promise<string | undefined> {
  const res = await readRegularFileCapped(filePath, MAX_IMPORT_BYTES);
  if (res.kind === "missing") return undefined;
  if (res.kind !== "ok") {
    throw new Error(`Refusing ${res.kind} Host registry file: ${path.basename(filePath)}`);
  }
  return res.content;
}

async function backupHostRegistryFile(input: {
  paseoHome: string;
  importId: string;
  fileName: string;
  rawContent: string;
}): Promise<void> {
  const targetDir = path.join(input.paseoHome, "projects", "dev-import-backups", input.importId);
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  const backupPath = path.join(targetDir, input.fileName);
  await writeJsonFileAtomic(backupPath, JSON.parse(input.rawContent));
}

function applyProjectKeyBackfills(
  merged: PersistedProjectRecord[],
  backfills: ReadonlyArray<{ projectId: string; previousKey: string }> | undefined,
): boolean {
  if (!backfills?.length) return false;
  let mutated = false;
  for (const backfill of backfills) {
    const idx = merged.findIndex((item) => item.projectId === backfill.projectId);
    if (idx === -1) continue;
    const current = merged[idx]!;
    if (current.projectKey === backfill.previousKey) continue;
    const prev = current.previousProjectKeys ?? [];
    if (prev.includes(backfill.previousKey)) continue;
    merged[idx] = { ...current, previousProjectKeys: [...prev, backfill.previousKey] };
    mutated = true;
  }
  return mutated;
}

async function mergeImportedProjects(input: {
  paseoHome: string;
  importId: string;
  incoming: readonly PersistedProjectRecord[];
  projectKeyBackfills?: ReadonlyArray<{ projectId: string; previousKey: string }>;
}): Promise<{ added: number; projectIdRemap: Map<string, string> }> {
  const projectIdRemap = new Map<string, string>();
  if (input.incoming.length === 0 && !input.projectKeyBackfills?.length) {
    return { added: 0, projectIdRemap };
  }

  const projectsFile = path.join(input.paseoHome, "projects", "projects.json");
  const existingRaw = await readExistingRegistryOrThrow(projectsFile);
  const existing = existingRaw
    ? z.array(PersistedProjectRecordSchema).parse(JSON.parse(existingRaw))
    : [];

  const index = indexProjects(existing);
  const merged = [...existing];
  let added = 0;
  for (const candidate of input.incoming) {
    if (candidate.systemProject != null) continue;
    const matched = findMatchingProject(index, candidate);
    if (matched) {
      if (matched.projectId !== candidate.projectId) {
        projectIdRemap.set(candidate.projectId, matched.projectId);
      }
      continue;
    }
    merged.push(candidate);
    addProjectToIndex(index, candidate);
    added += 1;
  }

  const backfilled = applyProjectKeyBackfills(merged, input.projectKeyBackfills);
  if (added > 0 || backfilled) {
    if (existingRaw !== undefined) {
      await backupHostRegistryFile({
        paseoHome: input.paseoHome,
        importId: input.importId,
        fileName: "projects.json",
        rawContent: existingRaw,
      });
    }
    await writeJsonFileAtomic(projectsFile, merged);
  }
  return { added, projectIdRemap };
}

async function mergeImportedWorkspaces(input: {
  paseoHome: string;
  importId: string;
  incoming: readonly PersistedWorkspaceRecord[];
  projectIdRemap: ReadonlyMap<string, string>;
}): Promise<number> {
  if (input.incoming.length === 0) return 0;

  const workspacesFile = path.join(input.paseoHome, "projects", "workspaces.json");
  const existingRaw = await readExistingRegistryOrThrow(workspacesFile);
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
        importId: input.importId,
        fileName: "workspaces.json",
        rawContent: existingRaw,
      });
    }
    await writeJsonFileAtomic(workspacesFile, merged);
  }
  return added;
}

async function mergeImportedLabels(input: {
  paseoHome: string;
  importId: string;
  incoming: readonly WorkspaceLabelDefinition[];
}): Promise<number> {
  if (input.incoming.length === 0) return 0;

  const labelsFile = path.join(input.paseoHome, "projects", "workspace-labels.json");
  const existingRaw = await readExistingRegistryOrThrow(labelsFile);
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
        importId: input.importId,
        fileName: "workspace-labels.json",
        rawContent: existingRaw,
      });
    }
    await writeJsonFileAtomic(labelsFile, merged);
  }
  return added;
}

async function quarantineRejectedImport(input: {
  projectsDir: string;
  importPath: string;
  unlinkOnly: boolean;
  error: string;
  importId?: string;
  sourceDigest?: string;
  logger?: Logger;
}): Promise<DevRegistryImportResult> {
  let quarantinedFile: string | undefined;
  if (input.unlinkOnly) {
    await rm(input.importPath, { force: true }).catch(() => {});
  } else {
    const rejectedName = `dev-migration-import.rejected-${Date.now()}.json`;
    try {
      await rename(input.importPath, path.join(input.projectsDir, rejectedName));
      quarantinedFile = rejectedName;
    } catch {
      await rm(input.importPath, { force: true }).catch(() => {});
    }
  }
  const receipt: DevRegistryImportReceipt = {
    version: 1,
    status: "failed",
    ...(input.importId ? { importId: input.importId } : {}),
    ...(input.sourceDigest ? { sourceDigest: input.sourceDigest } : {}),
    failedAt: new Date().toISOString(),
    error: input.error,
    ...(quarantinedFile ? { quarantinedFile } : {}),
  };
  await writeJsonFileAtomic(
    path.join(input.projectsDir, DEV_REGISTRY_IMPORT_RECEIPT_FILENAME),
    receipt,
  ).catch(() => {});
  input.logger?.error(
    { err: input.error, importId: input.importId, quarantinedFile },
    "Quarantined rejected staged Dev migration registry import",
  );
  return {
    applied: false,
    projectsAdded: 0,
    workspacesAdded: 0,
    labelsAdded: 0,
    error: input.error,
  };
}

export async function readDevRegistryImportStatus(
  paseoHome: string,
): Promise<DevRegistryImportStatus> {
  const projectsDir = path.join(paseoHome, "projects");
  const importPath = path.join(projectsDir, DEV_REGISTRY_IMPORT_FILENAME);
  const receiptPath = path.join(projectsDir, DEV_REGISTRY_IMPORT_RECEIPT_FILENAME);
  const importCheck = await readRegularFileCapped(importPath, 1).catch(() => ({
    kind: "missing" as const,
  }));
  const pendingFileExists = importCheck.kind !== "missing";
  const receiptRes = await readRegularFileCapped(receiptPath, MAX_RECEIPT_BYTES).catch(() => ({
    kind: "missing" as const,
  }));
  if (receiptRes.kind !== "ok") {
    return { pendingFileExists };
  }
  try {
    const parsed = DevRegistryImportReceiptSchema.safeParse(JSON.parse(receiptRes.content));
    return { pendingFileExists, ...(parsed.success ? { receipt: parsed.data } : {}) };
  } catch {
    return { pendingFileExists };
  }
}

/**
 * Applies any validated Dev-container registry import staged by the installation coordinator
 * before the Host daemon loads its in-memory project, workspace, and label caches.
 * Never throws so a malformed or rejected import file can never prevent Host startup.
 */
export async function applyPendingDevRegistryImport(
  paseoHome: string,
  logger?: Logger,
): Promise<DevRegistryImportResult> {
  const projectsDir = path.join(paseoHome, "projects");
  const importPath = path.join(projectsDir, DEV_REGISTRY_IMPORT_FILENAME);
  const readRes = await readRegularFileCapped(importPath, MAX_IMPORT_BYTES);
  if (readRes.kind === "missing") {
    return { applied: false, projectsAdded: 0, workspacesAdded: 0, labelsAdded: 0 };
  }
  if (readRes.kind !== "ok") {
    return quarantineRejectedImport({
      projectsDir,
      importPath,
      unlinkOnly: readRes.kind === "symlink",
      error: `Refused ${readRes.kind} staged Dev registry import file.`,
      logger,
    });
  }

  let parsedImportId: string | undefined;
  let parsedSourceDigest: string | undefined;
  try {
    const rawJson = JSON.parse(readRes.content) as Record<string, unknown> | null;
    if (rawJson && typeof rawJson === "object") {
      if (typeof rawJson.importId === "string") parsedImportId = rawJson.importId;
      if (typeof rawJson.sourceDigest === "string") parsedSourceDigest = rawJson.sourceDigest;
    }
    const payload = DevRegistryImportSchema.parse(rawJson);
    const { added: projectsAdded, projectIdRemap } = await mergeImportedProjects({
      paseoHome,
      importId: payload.importId,
      incoming: payload.projects,
      projectKeyBackfills: payload.projectKeyBackfills,
    });
    const workspacesAdded = await mergeImportedWorkspaces({
      paseoHome,
      importId: payload.importId,
      incoming: payload.workspaces,
      projectIdRemap,
    });
    const labelsAdded = await mergeImportedLabels({
      paseoHome,
      importId: payload.importId,
      incoming: payload.labels,
    });

    const appliedReceipt: DevRegistryImportReceipt = {
      version: 1,
      status: "applied",
      importId: payload.importId,
      sourceDigest: payload.sourceDigest,
      appliedAt: new Date().toISOString(),
      projectIdMap: Object.fromEntries(projectIdRemap),
      projectsAdded,
      workspacesAdded,
      labelsAdded,
    };
    await writeJsonFileAtomic(
      path.join(projectsDir, DEV_REGISTRY_IMPORT_RECEIPT_FILENAME),
      appliedReceipt,
    );
    await rm(importPath, { force: true });
    logger?.info(
      { importId: payload.importId, projectsAdded, workspacesAdded, labelsAdded },
      "Applied staged Dev migration registry import on Host startup",
    );
    return { applied: true, projectsAdded, workspacesAdded, labelsAdded };
  } catch (error) {
    return quarantineRejectedImport({
      projectsDir,
      importPath,
      unlinkOnly: false,
      error: error instanceof Error ? error.message : String(error),
      importId: parsedImportId,
      sourceDigest: parsedSourceDigest,
      logger,
    });
  }
}

export function isHostDaemonEligibleForDevRegistryImport(paseoHome: string): boolean {
  if (process.env.PASEO_NETWORK_MODE) return false;
  const resolved = path.resolve(paseoHome);
  return resolved !== "/home/paseo/.paseo" && !resolved.startsWith("/home/paseo/");
}

export async function applyPendingDevRegistryImportOnHostStartup(
  paseoHome: string,
  logger?: Logger,
): Promise<DevRegistryImportResult> {
  if (!isHostDaemonEligibleForDevRegistryImport(paseoHome)) {
    const projectsDir = path.join(paseoHome, "projects");
    const importPath = path.join(projectsDir, DEV_REGISTRY_IMPORT_FILENAME);
    const check = await readRegularFileCapped(importPath, 1).catch(() => ({
      kind: "missing" as const,
    }));
    if (check.kind !== "missing") {
      const error =
        "Staged Dev registry import was refused because this daemon is not a Host daemon.";
      await writeJsonFileAtomic(path.join(projectsDir, DEV_REGISTRY_IMPORT_RECEIPT_FILENAME), {
        version: 1,
        status: "failed",
        failedAt: new Date().toISOString(),
        error,
      } satisfies DevRegistryImportReceipt).catch(() => {});
      logger?.warn({ paseoHome }, error);
      return { applied: false, projectsAdded: 0, workspacesAdded: 0, labelsAdded: 0, error };
    }
    return { applied: false, projectsAdded: 0, workspacesAdded: 0, labelsAdded: 0 };
  }
  return applyPendingDevRegistryImport(paseoHome, logger);
}
