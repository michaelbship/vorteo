import type { DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { parseStoredAgentRecord } from "../agent/agent-storage.js";
import { readDevRegistryImportStatus } from "../migrations/dev-registry-import.migration.js";
import {
  closeDirFdSessions,
  DirFdHelperFatalError,
  openDirFdSession,
  type DirFdSession,
} from "./dev-migration-dirfd.js";
import { DevEnvironmentConflict } from "./dev-environment-state.js";

const PASEO_JSON_BUCKETS = new Set([
  "agents",
  "agent-journals",
  "agent-requests",
  "agent-switch-history",
  "creations",
  "projects",
  "schedules",
  "message-queues",
]);

export interface DevMigrationManifestEntry {
  scope: "paseo" | "provider";
  relPath: string;
  destRelPath?: string;
  sourceSha256: string;
  hostSha256: string;
  hostByteLength?: number;
  backupSubdir: "paseo" | "provider-home";
  verification?: "sha256" | "registry-import" | "registry-containment" | "backup-only";
  agentId?: string;
  scheduleId?: string;
  bothChangedKeptHost?: boolean;
  requiredRegistryIds?: string[];
}

export interface StoredDevMigrationReceipt {
  version: number;
  migratedAt: string;
  sourceKind: string;
  sourceDigest: string;
  backupDir: string;
  hostProjectsRoot: string | null;
  stagedImportId?: string;
  excludedPaths?: string[];
  manifest: DevMigrationManifestEntry[];
  result: DevMigrationResult;
}

export function sha256Buffer(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function manifestEntryKey(scope: "paseo" | "provider", relPath: string): string {
  return `${scope}:${relPath}`;
}

export function isValidManifestEntry(entry: unknown): entry is DevMigrationManifestEntry {
  const e = entry as Partial<DevMigrationManifestEntry> | null;
  return Boolean(
    e &&
    (e.scope === "paseo" || e.scope === "provider") &&
    (e.backupSubdir === "paseo" || e.backupSubdir === "provider-home") &&
    typeof e.relPath === "string" &&
    typeof e.sourceSha256 === "string" &&
    typeof e.hostSha256 === "string",
  );
}

export async function readOptionalPriorReceipt(
  receiptPath: string,
): Promise<Partial<StoredDevMigrationReceipt> | undefined> {
  try {
    const st = await lstat(receiptPath);
    if (!st.isFile() || st.isSymbolicLink()) return undefined;
    const raw = await readFile(receiptPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredDevMigrationReceipt>;
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function readAndParseMigrationReceipt(
  receiptPath: string,
): Promise<Partial<StoredDevMigrationReceipt>> {
  let rawReceipt: string;
  try {
    const st = await lstat(receiptPath);
    if (!st.isFile() || st.isSymbolicLink()) throw new Error("not a regular file");
    rawReceipt = await readFile(receiptPath, "utf8");
  } catch {
    throw new DevEnvironmentConflict(
      "Migration receipt is missing or unreadable; re-run data migration before destructive cutover.",
    );
  }
  try {
    return JSON.parse(rawReceipt) as Partial<StoredDevMigrationReceipt>;
  } catch {
    throw new DevEnvironmentConflict(
      "Migration receipt is corrupt; re-run data migration before destructive cutover.",
    );
  }
}

async function verifyHostAgentEntry(
  entry: DevMigrationManifestEntry,
  hostSession: DirFdSession,
  getHostAgentIds: () => Promise<Set<string>>,
): Promise<void> {
  const dest = entry.destRelPath ?? entry.relPath;
  let hostBytes: Buffer | undefined;
  try {
    hostBytes = await hostSession.read(dest);
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    hostBytes = undefined;
  }
  if (!hostBytes) {
    // Missing on Host: either moved by AgentStorage to a new cwd folder, or intentionally deleted by owner.
    return;
  }
  if (sha256Buffer(hostBytes) === entry.hostSha256) return;
  try {
    const parsed = parseStoredAgentRecord(JSON.parse(hostBytes.toString("utf8")) as unknown);
    if (!entry.agentId || parsed.id === entry.agentId) return;
  } catch {
    // Fall through to full scan in case another valid file holds this agentId
  }
  if (entry.agentId && (await getHostAgentIds()).has(entry.agentId)) return;
  throw new DevEnvironmentConflict(
    `Migrated Host content mismatch for ${dest}; re-run migration before destructive cutover.`,
  );
}

function verifyHostJsonPayload(
  entry: DevMigrationManifestEntry,
  hostBytes: Buffer,
  bucket: string,
): void {
  const dest = entry.destRelPath ?? entry.relPath;
  let parsed: unknown;
  try {
    parsed = JSON.parse(hostBytes.toString("utf8"));
  } catch {
    throw new DevEnvironmentConflict(
      `Migrated Host content mismatch for ${dest}; re-run migration before destructive cutover.`,
    );
  }
  if (bucket !== "schedules") return;
  const obj = parsed as { id?: unknown } | null;
  if (!obj || typeof obj !== "object" || (entry.scheduleId && obj.id !== entry.scheduleId)) {
    throw new DevEnvironmentConflict(
      `Migrated Host content mismatch for ${dest}; re-run migration before destructive cutover.`,
    );
  }
}

async function verifyHostTranscriptPrefix(
  entry: DevMigrationManifestEntry,
  hostSession: DirFdSession,
): Promise<void> {
  const dest = entry.destRelPath ?? entry.relPath;
  const check = await hostSession.statHash(
    dest,
    entry.hostByteLength !== undefined ? { prefixBytes: entry.hostByteLength } : undefined,
  );
  if (!check.exists) return; // Owner deleted transcript on Host (S4)
  if (!check.regular || check.prefixShort || check.sha256 !== entry.hostSha256) {
    throw new DevEnvironmentConflict(
      `Migrated Host transcript was truncated or altered for ${dest}; re-run migration before destructive cutover.`,
    );
  }
}

async function verifyMutableHostCopy(input: {
  entry: DevMigrationManifestEntry;
  hostSession: DirFdSession;
  getHostAgentIds: () => Promise<Set<string>>;
}): Promise<void> {
  const { entry, hostSession } = input;
  const dest = entry.destRelPath ?? entry.relPath;
  if (entry.bothChangedKeptHost) {
    // Both Dev and Host changed on rerun; Host copy was preserved and newer Dev copy is in backup.
    return;
  }
  if (entry.scope === "paseo" && dest.startsWith("agents/")) {
    await verifyHostAgentEntry(entry, hostSession, input.getHostAgentIds);
    return;
  }
  if (dest.endsWith(".jsonl")) {
    await verifyHostTranscriptPrefix(entry, hostSession);
    return;
  }
  const hostStat = await hostSession.statHash(dest);
  if (!hostStat.exists) return; // Owner deleted file on Host after import (S4)
  if (!hostStat.regular) {
    throw new DevEnvironmentConflict(
      `Migrated Host content mismatch for ${dest}; re-run migration before destructive cutover.`,
    );
  }
  if (hostStat.sha256 === entry.hostSha256) return;

  const bucket = dest.split("/")[0] ?? "";
  if (entry.scope === "paseo" && PASEO_JSON_BUCKETS.has(bucket)) {
    const hostBytes = await hostSession.read(dest);
    verifyHostJsonPayload(entry, hostBytes, bucket);
  }
}

async function verifyManifestEntry(
  entry: unknown,
  sessions: Map<string, DirFdSession>,
  expectedBackupDir: string,
  hostPaseoHome: string,
  hostOsHome: string,
  getHostAgentIds: () => Promise<Set<string>>,
): Promise<void> {
  if (!isValidManifestEntry(entry)) {
    throw new DevEnvironmentConflict(
      "Migration receipt contains an invalid manifest entry; re-run migration.",
    );
  }
  const getSession = async (root: string): Promise<DirFdSession> => {
    const existing = sessions.get(root);
    if (existing) return existing;
    const opened = await openDirFdSession(root);
    sessions.set(root, opened);
    return opened;
  };
  const backupRoot = path.join(expectedBackupDir, entry.backupSubdir);
  const backupStat = await (await getSession(backupRoot)).statHash(entry.relPath);
  if (!backupStat.exists || !backupStat.regular) {
    throw new DevEnvironmentConflict(
      `Pre-migration backup is missing or unreadable for ${entry.relPath}; re-run migration before destructive cutover.`,
    );
  }
  if (backupStat.sha256 !== entry.sourceSha256) {
    throw new DevEnvironmentConflict(
      `Pre-migration backup content mismatch for ${entry.relPath}; re-run migration before destructive cutover.`,
    );
  }
  if (
    entry.verification === "registry-import" ||
    entry.verification === "registry-containment" ||
    entry.verification === "backup-only"
  ) {
    return;
  }
  const hostRoot = entry.scope === "paseo" ? hostPaseoHome : hostOsHome;
  await verifyMutableHostCopy({
    entry,
    hostSession: await getSession(hostRoot),
    getHostAgentIds,
  });
}

async function assertRegistryImportApplied(input: {
  hostPaseoHome: string;
  stagedImportId?: string;
  expectedSourceDigest: string;
}): Promise<void> {
  const importStatus = await readDevRegistryImportStatus(input.hostPaseoHome);
  if (importStatus.pendingFileExists) {
    if (importStatus.receipt?.status === "failed") {
      throw new DevEnvironmentConflict(
        `Host startup refused or failed to apply staged Dev registries (${importStatus.receipt.error}). Re-run data migration on the Host daemon before cutover.`,
      );
    }
    throw new DevEnvironmentConflict(
      "Migrated Dev projects, workspaces, or labels are staged for Host import. Restart the Host daemon through Installation controls so Host loads them, then retry.",
    );
  }
  if (!input.stagedImportId) return;
  const applied = importStatus.receipt;
  if (applied?.status === "failed") {
    throw new DevEnvironmentConflict(
      `Host startup failed to apply staged Dev registries (${applied.error}). Re-run data migration before destructive cutover.`,
    );
  }
  if (
    applied?.status !== "applied" ||
    applied.importId !== input.stagedImportId ||
    applied.sourceDigest !== input.expectedSourceDigest
  ) {
    throw new DevEnvironmentConflict(
      "Staged Dev registry import has not been applied by the Host daemon for this migration. Restart the Host daemon or re-run data migration before destructive cutover.",
    );
  }
}

export async function verifyMigrationReceiptAndBackup(input: {
  receiptPath: string;
  expectedBackupDir: string;
  expectedSourceDigest: string;
  hostPaseoHome: string;
  hostOsHome: string;
  expectedFileCount: number;
  scanHostAgentIds: (
    hostPaseoHome: string,
    hostSession: DirFdSession,
  ) => Promise<{ allIds: Set<string> }>;
}): Promise<void> {
  const receipt = await readAndParseMigrationReceipt(input.receiptPath);
  if (
    receipt.version !== 1 ||
    receipt.backupDir !== input.expectedBackupDir ||
    receipt.sourceDigest !== input.expectedSourceDigest ||
    !Array.isArray(receipt.manifest)
  ) {
    throw new DevEnvironmentConflict(
      "Migration receipt does not match current Dev data or backup record; re-run migration before destructive cutover.",
    );
  }
  if ((receipt.result?.conflictsCount ?? 0) > 0 || (receipt.result?.unreadableEntries ?? 0) > 0) {
    throw new DevEnvironmentConflict(
      "Migration receipt records unresolved conflicts or unreadable entries; reconcile and re-run migration.",
    );
  }
  const accountedCount = receipt.manifest.length + (receipt.excludedPaths?.length ?? 0);
  if (input.expectedFileCount > 0 && accountedCount < input.expectedFileCount) {
    throw new DevEnvironmentConflict(
      "Migration receipt manifest is incomplete for current Dev data; re-run migration before destructive cutover.",
    );
  }
  await assertRegistryImportApplied({
    hostPaseoHome: input.hostPaseoHome,
    stagedImportId: receipt.stagedImportId,
    expectedSourceDigest: input.expectedSourceDigest,
  });
  const sessions = new Map<string, DirFdSession>();
  let cachedHostAgentIds: Set<string> | undefined;
  const getHostAgentIds = async (): Promise<Set<string>> => {
    if (cachedHostAgentIds) return cachedHostAgentIds;
    let hostSession = sessions.get(input.hostPaseoHome);
    if (!hostSession) {
      hostSession = await openDirFdSession(input.hostPaseoHome);
      sessions.set(input.hostPaseoHome, hostSession);
    }
    cachedHostAgentIds = (await input.scanHostAgentIds(input.hostPaseoHome, hostSession)).allIds;
    return cachedHostAgentIds;
  };
  try {
    for (const entry of receipt.manifest) {
      await verifyManifestEntry(
        entry,
        sessions,
        input.expectedBackupDir,
        input.hostPaseoHome,
        input.hostOsHome,
        getHostAgentIds,
      );
    }
  } finally {
    await closeDirFdSessions(Array.from(sessions.values()));
  }
}
