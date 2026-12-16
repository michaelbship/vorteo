import { WorkspaceLabelDefinitionSchema } from "@getpaseo/protocol/messages";
import { StoredScheduleSchema } from "@getpaseo/protocol/schedule/types";
import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import { constants as fsConstants } from "node:fs";
import { mkdir, open, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { parseStoredAgentRecord } from "../agent/agent-storage.js";
import { writeJsonFileAtomic } from "../atomic-file.js";
import {
  createImportedPathValidationContext,
  resolvePathPreservingMissingTail,
  validateImportedHostPath,
  type ImportedPathValidationContext,
} from "../execution-installation/dev-migration-paths.js";
import {
  PersistedProjectRecordSchema,
  PersistedWorkspaceRecordSchema,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
} from "../workspace-registry.js";
import {
  isAllowedBuiltinProvider,
  sanitizeImportedAgentRecord,
  sanitizeImportedProjectRecord,
  sanitizeImportedScheduleRecord,
  sanitizeImportedWorkspaceRecord,
} from "./dev-import-sanitizers.js";
import { validateAgentSidecar, type StagedSidecarKind } from "./dev-import-sidecar-validation.js";

export const DEV_REGISTRY_IMPORT_FILENAME = "dev-migration-import.json";
export const DEV_REGISTRY_IMPORT_RECEIPT_FILENAME = "dev-migration-import.receipt.json";
export const DEV_IMPORT_STAGING_DIR = path.join("migrations", "dev-import-staging");

const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;
const MAX_STAGED_FILE_BYTES = 16 * 1024 * 1024;
const MAX_STAGED_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_STAGED_FILES = 10_000;
const MAX_REGISTRY_ITEMS = 5_000;
const MAX_SCAN_HOST_AGENTS = 25_000;
// Startup must stay usable if one item stalls. Healthy imports advance this
// checkpoint between records, independent of the total size of the move.
const MAX_IMPORT_IDLE_MS = 15_000;
const SAFE_DIR_NAME_RE = /^[a-zA-Z0-9._-]+$/;

const StagedSidecarSchema = z.object({
  kind: z.literal("journal"),
  stagedRelPath: z.string().min(1),
  destRelPath: z.string().min(1),
});
export type StagedSidecarEntry = z.infer<typeof StagedSidecarSchema>;

const StagedConversationSchema = z.object({
  agentId: z.string().min(1),
  stagedAgentRelPath: z.string().min(1),
  destAgentRelPath: z.string().min(1),
  sidecars: z.array(StagedSidecarSchema),
});
export type StagedConversationEntry = z.infer<typeof StagedConversationSchema>;

const StagedScheduleSchema = z.object({
  scheduleId: z.string().min(1),
  stagedRelPath: z.string().min(1),
  destRelPath: z.string().min(1),
});
export type StagedScheduleEntry = z.infer<typeof StagedScheduleSchema>;

export const DevRegistryImportSchema = z.object({
  version: z.literal(1),
  importId: z.uuid(),
  sourceDigest: z.string().min(1),
  stagingDirName: z.string().regex(SAFE_DIR_NAME_RE).optional(),
  projects: z.array(PersistedProjectRecordSchema),
  projectKeyBackfills: z
    .array(z.object({ projectId: z.string().min(1), previousKey: z.string().min(1) }))
    .optional(),
  workspaces: z.array(PersistedWorkspaceRecordSchema),
  labels: z.array(WorkspaceLabelDefinitionSchema),
  conversations: z.array(StagedConversationSchema).optional(),
  schedules: z.array(StagedScheduleSchema).optional(),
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
    workspaceIdMap: z.record(z.string(), z.string()).optional(),
    projectsAdded: z.number().int().nonnegative(),
    workspacesAdded: z.number().int().nonnegative(),
    labelsAdded: z.number().int().nonnegative(),
    conversationsAdded: z.number().int().nonnegative().optional(),
    sidecarsAdded: z.number().int().nonnegative().optional(),
    schedulesAdded: z.number().int().nonnegative().optional(),
    appliedAgentIds: z.array(z.string()).optional(),
    skippedConversations: z.array(z.string()).optional(),
    skippedItems: z.array(z.string()).optional(),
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
  conversationsAdded?: number;
  sidecarsAdded?: number;
  schedulesAdded?: number;
  skippedItems?: string[];
  error?: string;
}

export interface DevRegistryImportStatus {
  pendingFileExists: boolean;
  receipt?: DevRegistryImportReceipt;
}

export interface ApplyDevImportOptions {
  projectsRoot?: string;
  root?: string;
  maxDurationMs?: number;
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
  | { kind: "ok"; bytes: Buffer }
  | { kind: "missing" }
  | { kind: "symlink" }
  | { kind: "non-regular" }
  | { kind: "too-large" };

async function readRegularBytesCapped(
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
    return { kind: "ok", bytes: Buffer.concat(chunks, total) };
  } finally {
    await fh.close().catch(() => {});
  }
}

function isSafeRelativePath(relPath: string, requiredPrefix?: string): boolean {
  if (!relPath || relPath.startsWith("/") || relPath.includes("\0") || relPath.includes("\\")) {
    return false;
  }
  const parts = relPath.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return false;
  if (requiredPrefix && !relPath.startsWith(requiredPrefix)) return false;
  return true;
}

async function writeFileExclusiveNoFollow(
  destPath: string,
  bytes: Buffer,
): Promise<"written" | "exists"> {
  await mkdir(path.dirname(destPath), { recursive: true, mode: 0o700 });
  let fh;
  try {
    fh = await open(
      destPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || code === "ELOOP") return "exists";
    throw error;
  }
  try {
    await fh.writeFile(bytes);
    await fh.sync();
    return "written";
  } finally {
    await fh.close().catch(() => {});
  }
}

async function readExistingRegistryOrThrow(filePath: string): Promise<string | undefined> {
  const res = await readRegularBytesCapped(filePath, MAX_IMPORT_BYTES);
  if (res.kind === "missing") return undefined;
  if (res.kind !== "ok") {
    throw new Error(`Refusing ${res.kind} Host registry file: ${path.basename(filePath)}`);
  }
  return res.bytes.toString("utf8");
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

interface ApplyBudget {
  deadlineMs: number;
  absoluteDeadlineMs: number;
  filesApplied: number;
  bytesApplied: number;
}

function advanceImportWindow(budget: ApplyBudget): boolean {
  const now = Date.now();
  if (now > budget.deadlineMs) return false;
  budget.deadlineMs = Math.min(budget.absoluteDeadlineMs, now + MAX_IMPORT_IDLE_MS);
  return true;
}

function isBudgetExceeded(budget: ApplyBudget): string | null {
  if (!advanceImportWindow(budget)) return "startup import time budget exceeded";
  if (budget.filesApplied >= MAX_STAGED_FILES) return "startup import file cap exceeded";
  if (budget.bytesApplied >= MAX_STAGED_TOTAL_BYTES) return "startup import byte cap exceeded";
  return null;
}

async function mergeImportedProjects(input: {
  paseoHome: string;
  importId: string;
  incoming: readonly PersistedProjectRecord[];
  projectKeyBackfills?: ReadonlyArray<{ projectId: string; previousKey: string }>;
  pathContext: ImportedPathValidationContext;
  budget: ApplyBudget;
  skippedItems: string[];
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
  let processed = 0;
  for (const candidate of input.incoming) {
    if (candidate.systemProject != null) continue;
    if (processed >= MAX_REGISTRY_ITEMS) {
      input.skippedItems.push(`project ${candidate.projectId}: registry item cap exceeded`);
      continue;
    }
    const budgetErr = isBudgetExceeded(input.budget);
    if (budgetErr) {
      input.skippedItems.push(`project ${candidate.projectId}: ${budgetErr}`);
      continue;
    }
    processed += 1;
    const pathCheck = await validateImportedHostPath({
      rawPath: candidate.rootPath,
      field: "rootPath",
      context: input.pathContext,
      deadlineMs: input.budget.deadlineMs,
    });
    if (!pathCheck.ok) {
      input.skippedItems.push(`project ${candidate.projectId}: ${pathCheck.reason}`);
      continue;
    }
    const sanitized = sanitizeImportedProjectRecord({
      parsed: candidate,
      rootPath: pathCheck.value,
      projectKey: candidate.projectKey ?? null,
      previousProjectKeys: candidate.previousProjectKeys,
    });
    const matched = findMatchingProject(index, sanitized);
    if (matched) {
      if (matched.projectId !== sanitized.projectId) {
        projectIdRemap.set(sanitized.projectId, matched.projectId);
      }
      continue;
    }
    merged.push(sanitized);
    addProjectToIndex(index, sanitized);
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

async function validateWorkspacePathsAtApply(
  candidate: PersistedWorkspaceRecord,
  pathContext: ImportedPathValidationContext,
  deadlineMs: number,
): Promise<{ ok: true; resolvedCwd: string } | { ok: false; reason: string }> {
  const cwdCheck = await validateImportedHostPath({
    rawPath: candidate.cwd,
    field: "cwd",
    context: pathContext,
    deadlineMs,
  });
  if (!cwdCheck.ok) return cwdCheck;
  for (const [field, val] of [
    ["worktreeRoot", candidate.worktreeRoot],
    ["mainRepoRoot", candidate.mainRepoRoot],
  ] as const) {
    if (typeof val === "string") {
      const check = await validateImportedHostPath({
        rawPath: val,
        field,
        context: pathContext,
        deadlineMs,
      });
      if (!check.ok) return check;
    }
  }
  return { ok: true, resolvedCwd: cwdCheck.resolvedPath };
}

async function indexExistingHostWorkspacesByCwd(
  existing: readonly PersistedWorkspaceRecord[],
  budget: ApplyBudget,
): Promise<Map<string, PersistedWorkspaceRecord>> {
  const existingByCwd = new Map<string, PersistedWorkspaceRecord>();
  for (const ws of existing) {
    if (!advanceImportWindow(budget)) break;
    const resolved = await resolvePathPreservingMissingTail(ws.cwd);
    const prev = existingByCwd.get(resolved);
    if (!prev || (prev.archivedAt !== null && ws.archivedAt === null)) {
      existingByCwd.set(resolved, ws);
    }
  }
  return existingByCwd;
}

async function mergeImportedWorkspaces(input: {
  paseoHome: string;
  importId: string;
  incoming: readonly PersistedWorkspaceRecord[];
  projectIdRemap: ReadonlyMap<string, string>;
  pathContext: ImportedPathValidationContext;
  budget: ApplyBudget;
  skippedItems: string[];
}): Promise<{
  added: number;
  workspaceIdRemap: Map<string, string>;
  mergedWorkspaceIds: Set<string>;
}> {
  const workspaceIdRemap = new Map<string, string>();
  const workspacesFile = path.join(input.paseoHome, "projects", "workspaces.json");
  const existingRaw = await readExistingRegistryOrThrow(workspacesFile);
  const existing = existingRaw
    ? z.array(PersistedWorkspaceRecordSchema).parse(JSON.parse(existingRaw))
    : [];

  const existingIds = new Set(existing.map((item) => item.workspaceId));
  if (input.incoming.length === 0) {
    return { added: 0, workspaceIdRemap, mergedWorkspaceIds: existingIds };
  }

  const existingByCwd = await indexExistingHostWorkspacesByCwd(existing, input.budget);
  const merged = [...existing];
  let added = 0;
  let processed = 0;
  for (const candidate of input.incoming) {
    if (candidate.systemMembership != null) continue;
    if (existingIds.has(candidate.workspaceId)) continue;
    if (processed >= MAX_REGISTRY_ITEMS) {
      input.skippedItems.push(`workspace ${candidate.workspaceId}: registry item cap exceeded`);
      continue;
    }
    const budgetErr = isBudgetExceeded(input.budget);
    if (budgetErr) {
      input.skippedItems.push(`workspace ${candidate.workspaceId}: ${budgetErr}`);
      continue;
    }
    processed += 1;
    const pathCheck = await validateWorkspacePathsAtApply(
      candidate,
      input.pathContext,
      input.budget.deadlineMs,
    );
    if (!pathCheck.ok) {
      input.skippedItems.push(`workspace ${candidate.workspaceId}: ${pathCheck.reason}`);
      continue;
    }
    const existingCwdMatch = existingByCwd.get(pathCheck.resolvedCwd);
    if (existingCwdMatch) {
      workspaceIdRemap.set(candidate.workspaceId, existingCwdMatch.workspaceId);
      continue;
    }
    const remappedProjectId = input.projectIdRemap.get(candidate.projectId);
    const next = sanitizeImportedWorkspaceRecord({
      parsed: candidate,
      projectId: remappedProjectId ?? candidate.projectId,
      cwd: candidate.cwd,
      worktreeRoot: candidate.worktreeRoot ?? null,
      mainRepoRoot: candidate.mainRepoRoot ?? null,
      projectMembership: candidate.projectMembership ?? null,
    });
    merged.push(next);
    existingIds.add(next.workspaceId);
    existingByCwd.set(pathCheck.resolvedCwd, next);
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
  return { added, workspaceIdRemap, mergedWorkspaceIds: existingIds };
}

async function mergeImportedLabels(input: {
  paseoHome: string;
  importId: string;
  incoming: readonly WorkspaceLabelDefinition[];
  budget: ApplyBudget;
  skippedItems: string[];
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
  let processed = 0;
  for (const candidate of input.incoming) {
    if (existingNames.has(candidate.name)) continue;
    if (processed >= MAX_REGISTRY_ITEMS) {
      input.skippedItems.push(`label ${candidate.name}: registry item cap exceeded`);
      continue;
    }
    const budgetErr = isBudgetExceeded(input.budget);
    if (budgetErr) {
      input.skippedItems.push(`label ${candidate.name}: ${budgetErr}`);
      continue;
    }
    processed += 1;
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

const MANAGED_ACCOUNT_NAME_RE = /^(claude-account-|codex-account-)[a-zA-Z0-9._-]+$/;

async function listHostManagedAccountIds(paseoHome: string): Promise<Set<string>> {
  const allowed = new Set<string>();
  for (const [dirName, prefix] of [
    ["claude-accounts", "claude-account-"],
    ["codex-accounts", "codex-account-"],
  ] as const) {
    let entries;
    try {
      entries = await readdir(path.join(paseoHome, dirName), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !entry.isSymbolicLink() &&
        entry.name.startsWith(prefix) &&
        MANAGED_ACCOUNT_NAME_RE.test(entry.name)
      ) {
        allowed.add(entry.name);
      }
    }
  }
  return allowed;
}

function isAllowedHostProviderAtApply(
  provider: string,
  hostManagedAccounts: ReadonlySet<string>,
): boolean {
  return isAllowedBuiltinProvider(provider) || hostManagedAccounts.has(provider);
}

function sessionKey(provider: string, sessionId: string): string {
  return `${provider}\0${sessionId}`;
}

async function scanExistingHostAgentIds(
  paseoHome: string,
  budget: ApplyBudget,
): Promise<{ ids: Set<string>; sessions: Set<string>; truncated: boolean }> {
  const ids = new Set<string>();
  const sessions = new Set<string>();
  let scanned = 0;
  const agentsRoot = path.join(paseoHome, "agents");
  const stack = [agentsRoot];
  while (stack.length > 0) {
    if (!advanceImportWindow(budget) || scanned >= MAX_SCAN_HOST_AGENTS) {
      return { ids, sessions, truncated: true };
    }
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!advanceImportWindow(budget) || scanned >= MAX_SCAN_HOST_AGENTS) {
        return { ids, sessions, truncated: true };
      }
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      scanned += 1;
      try {
        const res = await readRegularBytesCapped(full, MAX_STAGED_FILE_BYTES);
        if (res.kind !== "ok") continue;
        const parsed = parseStoredAgentRecord(JSON.parse(res.bytes.toString("utf8")) as unknown);
        ids.add(parsed.id);
        if (parsed.persistence?.sessionId) {
          sessions.add(sessionKey(parsed.provider, parsed.persistence.sessionId));
        }
      } catch {
        // Skip unreadable/corrupt existing files without failing startup.
      }
    }
  }
  return { ids, sessions, truncated: false };
}

function requiredDestPrefixForSidecar(kind: StagedSidecarKind): string {
  switch (kind) {
    case "journal":
      return "agent-journals/";
  }
}

async function applyConversationSidecars(input: {
  paseoHome: string;
  stagingRoot: string;
  agentId: string;
  sidecars: readonly StagedSidecarEntry[];
  budget: ApplyBudget;
  skippedItems: string[];
}): Promise<
  { ok: true; sidecarsAdded: number } | { ok: false; sidecarsAdded: number; skipReason: string }
> {
  let sidecarsAdded = 0;
  for (const sidecar of input.sidecars) {
    const budgetErr = isBudgetExceeded(input.budget);
    if (budgetErr) {
      return { ok: false, sidecarsAdded, skipReason: budgetErr };
    }
    const prefix = requiredDestPrefixForSidecar(sidecar.kind);
    if (
      !isSafeRelativePath(sidecar.stagedRelPath) ||
      !isSafeRelativePath(sidecar.destRelPath, prefix)
    ) {
      input.skippedItems.push(`${sidecar.destRelPath}: invalid sidecar path`);
      continue;
    }
    const scRes = await readRegularBytesCapped(
      path.join(input.stagingRoot, sidecar.stagedRelPath),
      MAX_STAGED_FILE_BYTES,
    );
    if (scRes.kind !== "ok") {
      input.skippedItems.push(`${sidecar.destRelPath}: staged sidecar ${scRes.kind}`);
      continue;
    }
    const valid = validateAgentSidecar(
      sidecar.kind,
      sidecar.destRelPath,
      input.agentId,
      scRes.bytes,
    );
    if (!valid.ok) {
      input.skippedItems.push(`${sidecar.destRelPath}: ${valid.reason}`);
      continue;
    }
    const scWrite = await writeFileExclusiveNoFollow(
      path.join(input.paseoHome, sidecar.destRelPath),
      scRes.bytes,
    );
    if (scWrite === "written") {
      sidecarsAdded += 1;
      input.budget.filesApplied += 1;
      input.budget.bytesApplied += scRes.bytes.length;
    }
  }
  return { ok: true, sidecarsAdded };
}

async function applyStagedConversation(input: {
  paseoHome: string;
  stagingRoot: string;
  conv: StagedConversationEntry;
  existingAgentIds: Set<string>;
  existingSessions: Set<string>;
  hostManagedAccounts: ReadonlySet<string>;
  mergedWorkspaceIds: ReadonlySet<string>;
  workspaceIdRemap: ReadonlyMap<string, string>;
  pathContext: ImportedPathValidationContext;
  budget: ApplyBudget;
  skippedItems: string[];
}): Promise<{ applied: boolean; sidecarsAdded: number; skipReason?: string }> {
  const { conv } = input;
  if (
    !isSafeRelativePath(conv.stagedAgentRelPath) ||
    !isSafeRelativePath(conv.destAgentRelPath, "agents/")
  ) {
    return { applied: false, sidecarsAdded: 0, skipReason: "invalid staged agent path" };
  }
  if (input.existingAgentIds.has(conv.agentId)) {
    return { applied: false, sidecarsAdded: 0, skipReason: "agent already exists on Host" };
  }
  const stagedPath = path.join(input.stagingRoot, conv.stagedAgentRelPath);
  const readRes = await readRegularBytesCapped(stagedPath, MAX_STAGED_FILE_BYTES);
  if (readRes.kind !== "ok") {
    return { applied: false, sidecarsAdded: 0, skipReason: `staged agent ${readRes.kind}` };
  }
  let parsedAgent;
  try {
    parsedAgent = parseStoredAgentRecord(JSON.parse(readRes.bytes.toString("utf8")) as unknown);
  } catch {
    return { applied: false, sidecarsAdded: 0, skipReason: "invalid agent record schema" };
  }
  if (parsedAgent.id !== conv.agentId) {
    return { applied: false, sidecarsAdded: 0, skipReason: "agent id mismatch" };
  }
  // Round 6 #4: Provider must be a built-in provider or an existing Host managed account.
  if (!isAllowedHostProviderAtApply(parsedAgent.provider, input.hostManagedAccounts)) {
    return {
      applied: false,
      sidecarsAdded: 0,
      skipReason: `provider "${parsedAgent.provider}" is not a verified Host built-in or managed account`,
    };
  }
  const cwdCheck = await validateImportedHostPath({
    rawPath: parsedAgent.cwd,
    field: "cwd",
    context: input.pathContext,
    deadlineMs: input.budget.deadlineMs,
  });
  if (!cwdCheck.ok) {
    return { applied: false, sidecarsAdded: 0, skipReason: cwdCheck.reason };
  }
  let resolvedWorkspaceId: string | undefined;
  if (parsedAgent.workspaceId) {
    const mapped = input.workspaceIdRemap.get(parsedAgent.workspaceId) ?? parsedAgent.workspaceId;
    if (!input.mergedWorkspaceIds.has(mapped)) {
      return {
        applied: false,
        sidecarsAdded: 0,
        skipReason: `workspaceId "${parsedAgent.workspaceId}" was not imported or matched on Host`,
      };
    }
    resolvedWorkspaceId = mapped;
  }

  // B1 + Round 6 #1, #3, #4: Re-enforce the strict allowlist sanitizer at apply time.
  const sanitizedRes = sanitizeImportedAgentRecord({
    parsed: parsedAgent,
    cwd: cwdCheck.value,
    provider: parsedAgent.provider,
    workspaceId: resolvedWorkspaceId,
    remappedCwd: cwdCheck.value,
  });
  const sanitizedPersistence = sanitizedRes.record.persistence as
    | { provider: string; sessionId: string }
    | undefined;
  if (
    sanitizedPersistence &&
    input.existingSessions.has(
      sessionKey(sanitizedPersistence.provider, sanitizedPersistence.sessionId),
    )
  ) {
    return {
      applied: false,
      sidecarsAdded: 0,
      skipReason: `session "${sanitizedPersistence.sessionId}" is already held by another Host agent`,
    };
  }
  const sanitizedBytes = Buffer.from(`${JSON.stringify(sanitizedRes.record, null, 2)}\n`, "utf8");

  // Required #2: Write passive sidecars FIRST and the agent record LAST so a crash or budget
  // cut mid-conversation never leaves an agent record that suppresses sidecar retry on next boot.
  const scOutcome = await applyConversationSidecars({
    paseoHome: input.paseoHome,
    stagingRoot: input.stagingRoot,
    agentId: conv.agentId,
    sidecars: conv.sidecars,
    budget: input.budget,
    skippedItems: input.skippedItems,
  });
  if (!scOutcome.ok) {
    return {
      applied: false,
      sidecarsAdded: scOutcome.sidecarsAdded,
      skipReason: scOutcome.skipReason,
    };
  }
  const sidecarsAdded = scOutcome.sidecarsAdded;

  const destPath = path.join(input.paseoHome, conv.destAgentRelPath);
  const writeOutcome = await writeFileExclusiveNoFollow(destPath, sanitizedBytes);
  if (writeOutcome === "exists") {
    return { applied: false, sidecarsAdded, skipReason: "destination file already exists" };
  }
  input.existingAgentIds.add(conv.agentId);
  if (sanitizedPersistence) {
    input.existingSessions.add(
      sessionKey(sanitizedPersistence.provider, sanitizedPersistence.sessionId),
    );
  }
  input.budget.filesApplied += 1;
  input.budget.bytesApplied += sanitizedBytes.length;

  return { applied: true, sidecarsAdded };
}

async function applyOneStagedSchedule(input: {
  paseoHome: string;
  stagingRoot: string;
  sched: StagedScheduleEntry;
  appliedAgentIds: ReadonlySet<string>;
  hostManagedAccounts: ReadonlySet<string>;
  pathContext: ImportedPathValidationContext;
  budget: ApplyBudget;
  skippedItems: string[];
}): Promise<boolean> {
  const { sched } = input;
  const budgetErr = isBudgetExceeded(input.budget);
  if (budgetErr) {
    input.skippedItems.push(`schedule ${sched.scheduleId}: ${budgetErr}`);
    return false;
  }
  if (
    !isSafeRelativePath(sched.stagedRelPath) ||
    !isSafeRelativePath(sched.destRelPath, "schedules/")
  ) {
    input.skippedItems.push(`schedule ${sched.scheduleId}: invalid staged schedule path`);
    return false;
  }
  try {
    const readRes = await readRegularBytesCapped(
      path.join(input.stagingRoot, sched.stagedRelPath),
      MAX_STAGED_FILE_BYTES,
    );
    if (readRes.kind !== "ok") {
      input.skippedItems.push(`schedule ${sched.scheduleId}: staged file ${readRes.kind}`);
      return false;
    }
    const parsed = StoredScheduleSchema.safeParse(JSON.parse(readRes.bytes.toString("utf8")));
    if (!parsed.success || parsed.data.id !== sched.scheduleId) {
      input.skippedItems.push(`schedule ${sched.scheduleId}: invalid schedule schema`);
      return false;
    }
    // Required #1: Enforce filename equals <id>.json at apply time.
    const expectedDest = `schedules/${parsed.data.id}.json`;
    if (sched.destRelPath !== expectedDest) {
      input.skippedItems.push(
        `schedule ${sched.scheduleId}: destination filename does not match schedule id`,
      );
      return false;
    }
    let validatedCwd: string | undefined;
    if (parsed.data.target.type === "new-agent") {
      if (
        !isAllowedHostProviderAtApply(parsed.data.target.config.provider, input.hostManagedAccounts)
      ) {
        input.skippedItems.push(
          `schedule ${sched.scheduleId}: provider "${parsed.data.target.config.provider}" is not a verified Host built-in or managed account`,
        );
        return false;
      }
      const cwdCheck = await validateImportedHostPath({
        rawPath: parsed.data.target.config.cwd,
        field: "target.config.cwd",
        context: input.pathContext,
        deadlineMs: input.budget.deadlineMs,
      });
      if (!cwdCheck.ok) {
        input.skippedItems.push(`schedule ${sched.scheduleId}: ${cwdCheck.reason}`);
        return false;
      }
      validatedCwd = cwdCheck.value;
    } else if (!input.appliedAgentIds.has(parsed.data.target.agentId)) {
      input.skippedItems.push(
        `schedule ${sched.scheduleId}: targeted agent ${parsed.data.target.agentId} was not migrated`,
      );
      return false;
    }
    // Required #1: Re-enforce allowlist sanitizer (paused, runs: [], no governor/quota state).
    const sanitized = sanitizeImportedScheduleRecord({
      parsed: parsed.data,
      validatedCwd,
    });
    const sanitizedBytes = Buffer.from(`${JSON.stringify(sanitized, null, 2)}\n`, "utf8");
    const writeOutcome = await writeFileExclusiveNoFollow(
      path.join(input.paseoHome, expectedDest),
      sanitizedBytes,
    );
    if (writeOutcome !== "written") return false;
    input.budget.filesApplied += 1;
    input.budget.bytesApplied += sanitizedBytes.length;
    return true;
  } catch (error) {
    input.skippedItems.push(
      `schedule ${sched.scheduleId}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

async function applyStagedConversationsLoop(input: {
  paseoHome: string;
  stagingRoot: string;
  conversations: readonly StagedConversationEntry[];
  existingAgentIds: Set<string>;
  existingSessions: Set<string>;
  hostManagedAccounts: ReadonlySet<string>;
  mergedWorkspaceIds: ReadonlySet<string>;
  workspaceIdRemap: ReadonlyMap<string, string>;
  pathContext: ImportedPathValidationContext;
  budget: ApplyBudget;
  skippedItems: string[];
}): Promise<{
  conversationsAdded: number;
  sidecarsAdded: number;
  appliedAgentIds: string[];
  skippedConversations: string[];
}> {
  let conversationsAdded = 0;
  let sidecarsAdded = 0;
  const appliedAgentIds: string[] = [];
  const skippedConversations: string[] = [];
  for (const conv of input.conversations) {
    const budgetErr = isBudgetExceeded(input.budget);
    if (budgetErr) {
      skippedConversations.push(`${conv.agentId}: ${budgetErr}`);
      input.skippedItems.push(`agent ${conv.agentId}: ${budgetErr}`);
      continue;
    }
    try {
      const outcome = await applyStagedConversation({
        paseoHome: input.paseoHome,
        stagingRoot: input.stagingRoot,
        conv,
        existingAgentIds: input.existingAgentIds,
        existingSessions: input.existingSessions,
        hostManagedAccounts: input.hostManagedAccounts,
        mergedWorkspaceIds: input.mergedWorkspaceIds,
        workspaceIdRemap: input.workspaceIdRemap,
        pathContext: input.pathContext,
        budget: input.budget,
        skippedItems: input.skippedItems,
      });
      if (outcome.applied) {
        conversationsAdded += 1;
        sidecarsAdded += outcome.sidecarsAdded;
        appliedAgentIds.push(conv.agentId);
      } else if (outcome.skipReason) {
        skippedConversations.push(`${conv.agentId}: ${outcome.skipReason}`);
        input.skippedItems.push(`agent ${conv.agentId}: ${outcome.skipReason}`);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      skippedConversations.push(`${conv.agentId}: ${reason}`);
      input.skippedItems.push(`agent ${conv.agentId}: ${reason}`);
    }
  }
  return { conversationsAdded, sidecarsAdded, appliedAgentIds, skippedConversations };
}

async function applyStagedConversationsAndSchedules(input: {
  paseoHome: string;
  payload: DevRegistryImportPayload;
  mergedWorkspaceIds: ReadonlySet<string>;
  workspaceIdRemap: ReadonlyMap<string, string>;
  pathContext: ImportedPathValidationContext;
  budget: ApplyBudget;
  skippedItems: string[];
}): Promise<{
  conversationsAdded: number;
  sidecarsAdded: number;
  schedulesAdded: number;
  appliedAgentIds: string[];
  skippedConversations: string[];
}> {
  const empty = {
    conversationsAdded: 0,
    sidecarsAdded: 0,
    schedulesAdded: 0,
    appliedAgentIds: [] as string[],
    skippedConversations: [] as string[],
  };
  const conversations = input.payload.conversations ?? [];
  const schedules = input.payload.schedules ?? [];
  if (conversations.length === 0 && schedules.length === 0) return empty;
  if (!input.payload.stagingDirName) {
    input.skippedItems.push("staged conversations/schedules skipped: missing stagingDirName");
    return empty;
  }

  const stagingRoot = path.join(
    input.paseoHome,
    DEV_IMPORT_STAGING_DIR,
    input.payload.stagingDirName,
  );
  const hostManagedAccounts = await listHostManagedAccountIds(input.paseoHome);
  const scanned =
    conversations.length > 0
      ? await scanExistingHostAgentIds(input.paseoHome, input.budget)
      : { ids: new Set<string>(), sessions: new Set<string>(), truncated: false };
  if (scanned.truncated) {
    input.skippedItems.push("existing Host agent scan hit startup time/item budget");
    return empty;
  }

  const convRes = await applyStagedConversationsLoop({
    paseoHome: input.paseoHome,
    stagingRoot,
    conversations,
    existingAgentIds: scanned.ids,
    existingSessions: scanned.sessions,
    hostManagedAccounts,
    mergedWorkspaceIds: input.mergedWorkspaceIds,
    workspaceIdRemap: input.workspaceIdRemap,
    pathContext: input.pathContext,
    budget: input.budget,
    skippedItems: input.skippedItems,
  });

  const { conversationsAdded, sidecarsAdded, appliedAgentIds, skippedConversations } = convRes;
  let schedulesAdded = 0;
  const appliedAgentIdSet = new Set(appliedAgentIds);
  for (const sched of schedules) {
    const applied = await applyOneStagedSchedule({
      paseoHome: input.paseoHome,
      stagingRoot,
      sched,
      appliedAgentIds: appliedAgentIdSet,
      hostManagedAccounts,
      pathContext: input.pathContext,
      budget: input.budget,
      skippedItems: input.skippedItems,
    });
    if (applied) schedulesAdded += 1;
  }

  // Required #2: Keep stagingRoot intact while anything was skipped so nothing is silently discarded.
  if (skippedConversations.length === 0 && input.skippedItems.length === 0) {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
  }
  return {
    conversationsAdded,
    sidecarsAdded,
    schedulesAdded,
    appliedAgentIds,
    skippedConversations,
  };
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
    "Quarantined rejected staged Dev migration import",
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
  const importCheck = await readRegularBytesCapped(importPath, 1).catch(() => ({
    kind: "missing" as const,
  }));
  const pendingFileExists = importCheck.kind !== "missing";
  const receiptRes = await readRegularBytesCapped(receiptPath, MAX_RECEIPT_BYTES).catch(() => ({
    kind: "missing" as const,
  }));
  if (receiptRes.kind !== "ok") {
    return { pendingFileExists };
  }
  try {
    const parsed = DevRegistryImportReceiptSchema.safeParse(
      JSON.parse(receiptRes.bytes.toString("utf8")),
    );
    return { pendingFileExists, ...(parsed.success ? { receipt: parsed.data } : {}) };
  } catch {
    return { pendingFileExists };
  }
}

async function resolveApplyProjectsRoot(
  paseoHome: string,
  overrideRoot?: string,
): Promise<string | undefined> {
  let candidate: string | undefined;
  if (overrideRoot && path.isAbsolute(overrideRoot)) {
    candidate = overrideRoot;
  } else {
    const res = await readRegularBytesCapped(
      path.join(paseoHome, "projects-folder.json"),
      64 * 1024,
    );
    if (res.kind !== "ok") return undefined;
    try {
      const parsed = JSON.parse(res.bytes.toString("utf8")) as {
        root?: unknown;
        folder?: unknown;
        path?: unknown;
      };
      if (typeof parsed.root === "string") candidate = parsed.root;
      else if (typeof parsed.folder === "string") candidate = parsed.folder;
      else if (typeof parsed.path === "string") candidate = parsed.path;
    } catch {
      return undefined;
    }
  }
  if (!candidate || !path.isAbsolute(candidate)) return undefined;
  return resolvePathPreservingMissingTail(candidate);
}

/**
 * Applies any validated Dev-container migration import staged by the installation coordinator
 * before the Host daemon loads its in-memory project, workspace, label, agent, and schedule stores.
 * Bounded in time and size across all phases, applied per conversation (sidecars first, agent last),
 * re-enforcing agent/schedule allowlists and path safety, and fail-open for daemon start.
 */
export async function applyPendingDevRegistryImport(
  paseoHome: string,
  logger?: Logger,
  options?: ApplyDevImportOptions,
): Promise<DevRegistryImportResult> {
  const projectsDir = path.join(paseoHome, "projects");
  const importPath = path.join(projectsDir, DEV_REGISTRY_IMPORT_FILENAME);
  const readRes = await readRegularBytesCapped(importPath, MAX_IMPORT_BYTES);
  if (readRes.kind === "missing") {
    return { applied: false, projectsAdded: 0, workspacesAdded: 0, labelsAdded: 0 };
  }
  if (readRes.kind !== "ok") {
    return quarantineRejectedImport({
      projectsDir,
      importPath,
      unlinkOnly: readRes.kind === "symlink",
      error: `Refused ${readRes.kind} staged Dev migration import file.`,
      logger,
    });
  }

  let parsedImportId: string | undefined;
  let parsedSourceDigest: string | undefined;
  try {
    const rawJson = JSON.parse(readRes.bytes.toString("utf8")) as Record<string, unknown> | null;
    if (rawJson && typeof rawJson === "object") {
      if (typeof rawJson.importId === "string") parsedImportId = rawJson.importId;
      if (typeof rawJson.sourceDigest === "string") parsedSourceDigest = rawJson.sourceDigest;
    }
    const payload = DevRegistryImportSchema.parse(rawJson);
    const effectiveProjectsRoot = await resolveApplyProjectsRoot(
      paseoHome,
      options?.projectsRoot ?? options?.root,
    );
    const pathContext = await createImportedPathValidationContext({
      projectsRoot: effectiveProjectsRoot,
      hostPaseoHome: paseoHome,
    });
    const skippedItems: string[] = [];
    const start = Date.now();
    const absoluteDeadlineMs = start + (options?.maxDurationMs ?? Infinity);
    const budget: ApplyBudget = {
      absoluteDeadlineMs,
      deadlineMs: Math.min(absoluteDeadlineMs, start + MAX_IMPORT_IDLE_MS),
      filesApplied: 0,
      bytesApplied: 0,
    };

    const { added: projectsAdded, projectIdRemap } = await mergeImportedProjects({
      paseoHome,
      importId: payload.importId,
      incoming: payload.projects,
      projectKeyBackfills: payload.projectKeyBackfills,
      pathContext,
      budget,
      skippedItems,
    });
    const {
      added: workspacesAdded,
      workspaceIdRemap,
      mergedWorkspaceIds,
    } = await mergeImportedWorkspaces({
      paseoHome,
      importId: payload.importId,
      incoming: payload.workspaces,
      projectIdRemap,
      pathContext,
      budget,
      skippedItems,
    });
    const labelsAdded = await mergeImportedLabels({
      paseoHome,
      importId: payload.importId,
      incoming: payload.labels,
      budget,
      skippedItems,
    });
    const stagedOutcome = await applyStagedConversationsAndSchedules({
      paseoHome,
      payload,
      mergedWorkspaceIds,
      workspaceIdRemap,
      pathContext,
      budget,
      skippedItems,
    });

    const appliedReceipt: DevRegistryImportReceipt = {
      version: 1,
      status: "applied",
      importId: payload.importId,
      sourceDigest: payload.sourceDigest,
      appliedAt: new Date().toISOString(),
      projectIdMap: Object.fromEntries(projectIdRemap),
      ...(workspaceIdRemap.size > 0
        ? { workspaceIdMap: Object.fromEntries(workspaceIdRemap) }
        : {}),
      projectsAdded,
      workspacesAdded,
      labelsAdded,
      conversationsAdded: stagedOutcome.conversationsAdded,
      sidecarsAdded: stagedOutcome.sidecarsAdded,
      schedulesAdded: stagedOutcome.schedulesAdded,
      appliedAgentIds: stagedOutcome.appliedAgentIds,
      ...(stagedOutcome.skippedConversations.length > 0
        ? { skippedConversations: stagedOutcome.skippedConversations }
        : {}),
      ...(skippedItems.length > 0 ? { skippedItems } : {}),
    };
    await writeJsonFileAtomic(
      path.join(projectsDir, DEV_REGISTRY_IMPORT_RECEIPT_FILENAME),
      appliedReceipt,
    );
    await rm(importPath, { force: true });
    logger?.info(
      {
        importId: payload.importId,
        projectsAdded,
        workspacesAdded,
        labelsAdded,
        conversationsAdded: stagedOutcome.conversationsAdded,
        sidecarsAdded: stagedOutcome.sidecarsAdded,
        schedulesAdded: stagedOutcome.schedulesAdded,
        skippedCount: skippedItems.length,
      },
      "Applied staged Dev migration import on Host startup",
    );
    return {
      applied: true,
      projectsAdded,
      workspacesAdded,
      labelsAdded,
      conversationsAdded: stagedOutcome.conversationsAdded,
      sidecarsAdded: stagedOutcome.sidecarsAdded,
      schedulesAdded: stagedOutcome.schedulesAdded,
      ...(skippedItems.length > 0 ? { skippedItems } : {}),
    };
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
  options?: ApplyDevImportOptions,
): Promise<DevRegistryImportResult> {
  if (!isHostDaemonEligibleForDevRegistryImport(paseoHome)) {
    const projectsDir = path.join(paseoHome, "projects");
    const importPath = path.join(projectsDir, DEV_REGISTRY_IMPORT_FILENAME);
    const check = await readRegularBytesCapped(importPath, 1).catch(() => ({
      kind: "missing" as const,
    }));
    if (check.kind !== "missing") {
      const error =
        "Staged Dev migration import was refused because this daemon is not a Host daemon.";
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
  return applyPendingDevRegistryImport(paseoHome, logger, options);
}
