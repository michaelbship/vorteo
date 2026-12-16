import { migrationItems, type ReportMigrationProgress } from "./dev-migration-progress.js";
import type { DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { readDevRegistryImportStatus } from "../migrations/dev-registry-import.migration.js";
import { closeDirFdSessions, openDirFdSession, type DirFdSession } from "./dev-migration-dirfd.js";
import { DevEnvironmentConflict } from "./dev-environment-state.js";

export interface DevMigrationManifestEntry {
  scope: "paseo" | "provider";
  relPath: string;
  destRelPath?: string;
  copiedByMigration?: boolean;
  importedCwd?: string;
  importedProvider?: string;
  sourceSha256: string;
  hostSha256: string;
  hostByteLength?: number;
  backupSubdir: "paseo" | "provider-home";
  verification?: "sha256" | "staged-import" | "registry-import" | "backup-only";
  agentId?: string;
  scheduleId?: string;
}

export interface StoredDevMigrationReceipt {
  version: number;
  migratedAt: string;
  sourceKind: string;
  sourceDigest: string;
  backupDir: string;
  hostProjectsRoot: string | null;
  stagedImportId?: string;
  migratedAgentIds?: string[];
  validAgentWorkspaceIds?: string[];
  workspaceIdRemap?: Record<string, string>;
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

async function verifyDirectHostCopy(input: {
  entry: DevMigrationManifestEntry;
  hostSession: DirFdSession;
}): Promise<void> {
  const { entry, hostSession } = input;
  const dest = entry.destRelPath ?? entry.relPath;
  const hostStat = await hostSession.statHash(dest);
  // Owner deleted or moved the file on Host after import; Host is authoritative once imported.
  if (!hostStat.exists) return;
  if (!hostStat.regular) {
    throw new DevEnvironmentConflict(
      `Migrated Host path is not a regular file for ${dest}; re-run migration before destructive cutover.`,
    );
  }
  // Transcripts (.jsonl) may be appended, rewritten, or compacted legitimately on Host after import.
  if (dest.endsWith(".jsonl")) return;
  if (hostStat.sha256 !== entry.hostSha256) {
    throw new DevEnvironmentConflict(
      `Migrated Host content mismatch for ${dest}; re-run migration before destructive cutover.`,
    );
  }
}

async function verifyManifestEntry(
  entry: unknown,
  sessions: Map<string, DirFdSession>,
  expectedBackupDir: string,
  hostPaseoHome: string,
  hostOsHome: string,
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
  // Staged Host stores are verified by backup SHA-256 + applied startup receipt;
  // backup-only entries (e.g., unmapped accounts) live only in the backup directory.
  if (
    entry.verification === "staged-import" ||
    entry.verification === "registry-import" ||
    entry.verification === "backup-only"
  ) {
    return;
  }
  const hostRoot = entry.scope === "paseo" ? hostPaseoHome : hostOsHome;
  await verifyDirectHostCopy({
    entry,
    hostSession: await getSession(hostRoot),
  });
}

async function assertStagedImportApplied(input: {
  hostPaseoHome: string;
  stagedImportId?: string;
  expectedSourceDigest: string;
}): Promise<void> {
  const importStatus = await readDevRegistryImportStatus(input.hostPaseoHome);
  if (importStatus.pendingFileExists) {
    if (importStatus.receipt?.status === "failed") {
      throw new DevEnvironmentConflict(
        `Host startup refused or failed to apply staged Dev migration import (${importStatus.receipt.error}). Re-run data migration on the Host daemon before cutover.`,
      );
    }
    throw new DevEnvironmentConflict(
      "Migrated Dev projects, workspaces, conversations, or schedules are staged for Host import. Restart the Host daemon through Installation controls so Host loads them, then retry.",
    );
  }
  if (!input.stagedImportId) return;
  const applied = importStatus.receipt;
  if (applied?.status === "failed") {
    throw new DevEnvironmentConflict(
      `Host startup failed to apply staged Dev migration import (${applied.error}). Re-run data migration before destructive cutover.`,
    );
  }
  if (
    applied?.status !== "applied" ||
    applied.importId !== input.stagedImportId ||
    applied.sourceDigest !== input.expectedSourceDigest
  ) {
    throw new DevEnvironmentConflict(
      "Staged Dev migration import has not been applied by the Host daemon for this migration. Restart the Host daemon or re-run data migration before destructive cutover.",
    );
  }
  // Required #3: Apply-time skips MUST block destructive removal until reconciled and re-run.
  const skippedCount = Math.max(
    applied.skippedItems?.length ?? 0,
    applied.skippedConversations?.length ?? 0,
  );
  if (skippedCount > 0) {
    const sample = (applied.skippedItems ?? applied.skippedConversations ?? [])
      .slice(0, 3)
      .join("; ");
    throw new DevEnvironmentConflict(
      `Host startup skipped ${skippedCount} staged Dev item(s) (${sample}). Reconcile or leave them out and re-run migration before removing the Dev container.`,
    );
  }
}

export async function verifyMigrationReceiptAndBackup(input: {
  onProgress?: ReportMigrationProgress;
  receiptPath: string;
  expectedBackupDir: string;
  expectedSourceDigest: string;
  hostPaseoHome: string;
  hostOsHome: string;
  expectedFileCount: number;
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
      "Migration receipt records unresolved conflicts or unreadable entries; reconcile or leave them out and re-run migration.",
    );
  }
  const accountedCount = receipt.manifest.length + (receipt.excludedPaths?.length ?? 0);
  if (input.expectedFileCount > 0 && accountedCount < input.expectedFileCount) {
    throw new DevEnvironmentConflict(
      "Migration receipt manifest is incomplete for current Dev data; re-run migration before destructive cutover.",
    );
  }
  await assertStagedImportApplied({
    hostPaseoHome: input.hostPaseoHome,
    stagedImportId: receipt.stagedImportId,
    expectedSourceDigest: input.expectedSourceDigest,
  });
  const sessions = new Map<string, DirFdSession>();
  try {
    for (const entry of migrationItems(receipt.manifest, input.onProgress, "verify", "backup")) {
      await verifyManifestEntry(
        entry,
        sessions,
        input.expectedBackupDir,
        input.hostPaseoHome,
        input.hostOsHome,
      );
    }
  } finally {
    await closeDirFdSessions(Array.from(sessions.values()));
  }
}
