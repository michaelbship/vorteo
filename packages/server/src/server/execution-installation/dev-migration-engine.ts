import { migrationItems, type ReportMigrationProgress } from "./dev-migration-progress.js";
import type { DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { StoredScheduleSchema } from "@getpaseo/protocol/schedule/types";
import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { parseStoredAgentRecord, type StoredAgentRecord } from "../agent/agent-storage.js";
import {
  isAllowedBuiltinProvider,
  isValidImportedSessionId,
  sanitizeImportedAgentRecord,
  sanitizeImportedScheduleRecord,
} from "../migrations/dev-import-sanitizers.js";
import { validateAgentSidecar } from "../migrations/dev-import-sidecar-validation.js";
import {
  DEV_IMPORT_STAGING_DIR,
  DEV_REGISTRY_IMPORT_FILENAME,
  readDevRegistryImportStatus,
  type DevRegistryImportPayload,
  type StagedConversationEntry,
  type StagedScheduleEntry,
} from "../migrations/dev-registry-import.migration.js";
import {
  managedAccountFamilyForProviderId,
  type DevAccountMapping,
  type ManagedAccountFamily,
} from "./dev-migration-accounts.js";
import { DirFdHelperFatalError, type DirFdSession } from "./dev-migration-dirfd.js";
import {
  validateImportedHostPath,
  type ImportedPathValidationContext,
  isDevSystemRunnerAgentRecord,
} from "./dev-migration-paths.js";
import {
  createStagedRegistryImportState,
  MERGEABLE_PROJECT_REGISTRIES,
  planProjectRegistryMigration,
  type StagedRegistryImportState,
} from "./dev-migration-registries.js";
import {
  isValidManifestEntry,
  manifestEntryKey,
  readOptionalPriorReceipt,
  sha256Buffer,
  type DevMigrationManifestEntry,
  type StoredDevMigrationReceipt,
} from "./dev-migration-verify.js";

export const DEV_EXCLUSIONS_FILENAME = "dev-exclusions.json";
const MAX_EXCLUSIONS_FILE_BYTES = 8 * 1024 * 1024;

export interface PersistedExclusions {
  version: 1;
  paths: string[];
}

export function normalizeExclusionKey(raw: string): string {
  const trimmed = raw.trim();
  const colonIdx = trimmed.indexOf(": ");
  return colonIdx > 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

export function isWriteOrBackupFailureDetail(detail: string): boolean {
  return /: (?:write failed|copy failed|backup failed)/i.test(detail);
}

export async function loadPersistedExclusions(hostPaseoHome: string): Promise<Set<string>> {
  const filePath = path.join(hostPaseoHome, "migrations", DEV_EXCLUSIONS_FILENAME);
  let fh;
  try {
    fh = await open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch {
    return new Set();
  }
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > MAX_EXCLUSIONS_FILE_BYTES) return new Set();
    const raw = (await fh.readFile()).toString("utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedExclusions>;
    if (parsed?.version !== 1 || !Array.isArray(parsed.paths)) return new Set();
    return new Set(
      parsed.paths
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map(normalizeExclusionKey),
    );
  } catch {
    return new Set();
  } finally {
    await fh.close().catch(() => {});
  }
}

export async function savePersistedExclusions(
  hostPaseoHome: string,
  exclusions: ReadonlySet<string>,
): Promise<void> {
  const dir = path.join(hostPaseoHome, "migrations");
  const filePath = path.join(dir, DEV_EXCLUSIONS_FILENAME);
  if (exclusions.size === 0) {
    await rm(filePath, { force: true }).catch(() => {});
    return;
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  const payload: PersistedExclusions = {
    version: 1,
    paths: Array.from(exclusions).sort(),
  };
  const fh = await open(
    tmpPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
    0o600,
  );
  try {
    await fh.writeFile(`${JSON.stringify(payload, null, 2)}\n`);
    await fh.sync();
  } finally {
    await fh.close().catch(() => {});
  }
  await rename(tmpPath, filePath);
}

export interface PriorMigrationContext {
  priorReceipt?: Partial<StoredDevMigrationReceipt>;
  directByKey: Map<string, DevMigrationManifestEntry>;
  appliedStagedByKey: Map<string, DevMigrationManifestEntry>;
  appliedAgentIds: Set<string>;
  appliedWorkspaceIds: Set<string>;
  appliedWorkspaceIdRemap: Map<string, string>;
}

function getMatchingAppliedReceipt(
  prior: Awaited<ReturnType<typeof readOptionalPriorReceipt>>,
  importStatus: Awaited<ReturnType<typeof readDevRegistryImportStatus>>,
) {
  if (!prior || importStatus.pendingFileExists) return undefined;
  if (
    prior.stagedImportId &&
    importStatus.receipt?.status === "applied" &&
    importStatus.receipt.importId === prior.stagedImportId
  ) {
    return importStatus.receipt;
  }
  return undefined;
}

function wasPriorStageFullyApplied(
  prior: Awaited<ReturnType<typeof readOptionalPriorReceipt>>,
  importStatus: Awaited<ReturnType<typeof readDevRegistryImportStatus>>,
): boolean {
  if (!prior || importStatus.pendingFileExists) return false;
  if (prior.stagedImportId) {
    const matched = getMatchingAppliedReceipt(prior, importStatus);
    return Boolean(
      matched &&
      !(matched.skippedItems?.length ?? 0) &&
      !(matched.skippedConversations?.length ?? 0),
    );
  }
  return (prior.result?.conflictsCount ?? 0) === 0 && (prior.result?.unreadableEntries ?? 0) === 0;
}

function collectPriorWorkspaceMappings(input: {
  prior: Partial<StoredDevMigrationReceipt>;
  importStatus: Awaited<ReturnType<typeof readDevRegistryImportStatus>>;
  appliedWorkspaceIds: Set<string>;
  appliedWorkspaceIdRemap: Map<string, string>;
}): void {
  for (const id of input.prior.validAgentWorkspaceIds ?? []) {
    if (typeof id === "string") input.appliedWorkspaceIds.add(id);
  }
  const receiptMap =
    input.importStatus.receipt?.status === "applied"
      ? (input.importStatus.receipt.workspaceIdMap ?? {})
      : {};
  for (const mapObj of [input.prior.workspaceIdRemap ?? {}, receiptMap]) {
    for (const [fromId, toId] of Object.entries(mapObj)) {
      if (typeof toId === "string") {
        input.appliedWorkspaceIdRemap.set(fromId, toId);
        input.appliedWorkspaceIds.add(toId);
      }
    }
  }
}

function proveLegacyCopies(
  prior: Partial<StoredDevMigrationReceipt>,
  manifest: DevMigrationManifestEntry[],
) {
  // Older receipts recorded both copied and identical transcripts as direct files.
  // Only the copy counter can prove every such file came from this migration.
  const transcripts = manifest.filter(
    (entry) =>
      isValidManifestEntry(entry) &&
      entry.verification === "sha256" &&
      (entry.scope === "provider" || /^(claude|codex)-accounts\//.test(entry.relPath)),
  );
  return transcripts.length === prior.result?.providerFilesMigrated;
}

function priorDirectEntry(entry: DevMigrationManifestEntry, legacyCopiesProven: boolean) {
  return { ...entry, copiedByMigration: entry.copiedByMigration ?? legacyCopiesProven };
}

export async function loadPriorMigrationContext(
  receiptPath: string,
  hostPaseoHome: string,
): Promise<PriorMigrationContext> {
  const directByKey = new Map<string, DevMigrationManifestEntry>();
  const appliedStagedByKey = new Map<string, DevMigrationManifestEntry>();
  const appliedAgentIds = new Set<string>();
  const appliedWorkspaceIds = new Set<string>();
  const appliedWorkspaceIdRemap = new Map<string, string>();
  const prior = await readOptionalPriorReceipt(receiptPath);
  if (!prior || !Array.isArray(prior.manifest)) {
    return {
      priorReceipt: prior,
      directByKey,
      appliedStagedByKey,
      appliedAgentIds,
      appliedWorkspaceIds,
      appliedWorkspaceIdRemap,
    };
  }
  const importStatus = await readDevRegistryImportStatus(hostPaseoHome);
  const matchingAppliedReceipt = getMatchingAppliedReceipt(prior, importStatus);
  const stagedFullyApplied = wasPriorStageFullyApplied(prior, importStatus);

  // Round 6 #7: Seed appliedAgentIds from a matching applied receipt even when some items were
  // skipped, so already-imported conversations do not false-conflict on rerun.
  if (matchingAppliedReceipt) {
    for (const id of matchingAppliedReceipt.appliedAgentIds ?? []) {
      if (typeof id === "string") appliedAgentIds.add(id);
    }
    collectPriorWorkspaceMappings({
      prior,
      importStatus,
      appliedWorkspaceIds,
      appliedWorkspaceIdRemap,
    });
  }
  if (stagedFullyApplied) {
    for (const id of prior.migratedAgentIds ?? []) {
      if (typeof id === "string") appliedAgentIds.add(id);
    }
  }

  const legacyCopiesProven = proveLegacyCopies(prior, prior.manifest);
  for (const entry of prior.manifest) {
    if (!isValidManifestEntry(entry) || entry.verification === "backup-only") continue;
    const key = manifestEntryKey(entry.scope, entry.relPath);
    if (entry.verification === "staged-import" || entry.verification === "registry-import") {
      const entryApplied =
        stagedFullyApplied || Boolean(entry.agentId && appliedAgentIds.has(entry.agentId));
      if (entryApplied) {
        appliedStagedByKey.set(key, entry);
        if (entry.agentId) appliedAgentIds.add(entry.agentId);
      }
      continue;
    }
    directByKey.set(key, priorDirectEntry(entry, legacyCopiesProven));
  }
  return {
    priorReceipt: prior,
    directByKey,
    appliedStagedByKey,
    appliedAgentIds,
    appliedWorkspaceIds,
    appliedWorkspaceIdRemap,
  };
}

export function sessionCompositeKey(provider: string, sessionId: string): string {
  return `${provider}\0${sessionId}`;
}

export async function scanHostAgentIds(
  hostPaseoHome: string,
  hostSession: DirFdSession,
  appliedAgentIds?: ReadonlySet<string>,
): Promise<{ allIds: Set<string>; usedSessions: Map<string, string> }> {
  const allIds = new Set<string>();
  const usedSessions = new Map<string, string>();
  const stack = [path.join(hostPaseoHome, "agents")];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      const st = await lstat(current);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === "." || entry.name === "..") continue;
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const rel = path.relative(hostPaseoHome, full).split(path.sep).join("/");
      try {
        const buf = await hostSession.read(rel);
        const parsed = parseStoredAgentRecord(JSON.parse(buf.toString("utf8")) as unknown);
        allIds.add(parsed.id);
        if (parsed.persistence?.sessionId && !appliedAgentIds?.has(parsed.id)) {
          usedSessions.set(
            sessionCompositeKey(parsed.provider, parsed.persistence.sessionId),
            parsed.id,
          );
        }
      } catch (err) {
        if (err instanceof DirFdHelperFatalError) throw err;
      }
    }
  }
  return { allIds, usedSessions };
}

export type TranscriptFamily = "claude" | "codex" | "pi";

export interface MigratedSessionRef {
  sourceProvider?: string;
  agentId: string;
  family: TranscriptFamily;
  /** Final Host provider id (e.g. "claude", "claude-account-host1", "codex", "pi"). */
  hostProvider: string;
  sessionId: string;
  remappedCwd: string;
}

export interface PendingStagedAgent {
  relPath: string;
  sourceSha256: string;
  parsed: StoredAgentRecord;
  cwd: string;
  mappedProvider: string;
  mappedWorkspaceId?: string;
  validSessionId?: string;
}

export interface MigrationEngineState {
  onProgress: ReportMigrationProgress;
  pathContext: ImportedPathValidationContext;
  devServerId?: string;
  hostServerId?: string;
  accountMap: DevAccountMapping;
  hostAgents: { allIds: Set<string>; usedSessions: Map<string, string> };
  prior: PriorMigrationContext;
  persistedExclusions: Set<string>;
  remapPath: (raw: string, root?: string) => { cwd: string; remapped: boolean };
  staged: StagedRegistryImportState;
  stagingImportId: string;
  stagedConversations: Map<string, StagedConversationEntry>;
  pendingAgents: PendingStagedAgent[];
  stagedSchedules: StagedScheduleEntry[];
  migratedAgentIds: Set<string>;
  migratedSessions: MigratedSessionRef[];
  claimedDevSessions: Set<string>;
  copiedSessions: Set<string>;
  result: DevMigrationResult;
  conflictPaths: string[];
  unreadablePaths: string[];
  rawUnreadablePaths: string[];
  excludedPaths: string[];
  excludedFilePaths: string[];
  pausedScheduleNames: string[];
  unmappedAccountIds: Set<string>;
  manifest: DevMigrationManifestEntry[];
  digestEntries: string[];
}

export function createInitialMigrationResult(input: {
  homeTranscriptsUnavailable: boolean;
  conflictPaths: string[];
  unreadablePaths: string[];
  excludedPaths: string[];
  pausedScheduleNames: string[];
}): DevMigrationResult {
  return {
    conversationsMigrated: 0,
    conversationsSkipped: 0,
    journalsMigrated: 0,
    uploadsMigrated: 0,
    creationsMigrated: 0,
    projectsMigrated: 0,
    workspacesMigrated: 0,
    labelsMigrated: 0,
    schedulesMigrated: 0,
    schedulesPaused: 0,
    pausedScheduleNames: input.pausedScheduleNames,
    providerFilesMigrated: 0,
    homeTranscriptsUnavailable: input.homeTranscriptsUnavailable,
    unmappedAccountsCount: 0,
    unmappedAccountIds: [],
    filesCopied: 0,
    filesSkipped: 0,
    excludedCount: 0,
    excludedPaths: input.excludedPaths,
    conflictsCount: 0,
    conflictPaths: input.conflictPaths,
    unreadableEntries: 0,
    unreadablePaths: input.unreadablePaths,
    symlinksRejected: 0,
    bytesCopied: 0,
    cwdRemapped: 0,
    unremappedPathsCount: 0,
    projectsMatchedExisting: 0,
    workspacesMatchedExisting: 0,
    workspacesSkippedExisting: 0,
    workspacesDuplicateCwd: 0,
    labelsSkippedExisting: 0,
    systemEntriesSkipped: 0,
    registryImportPending: false,
  };
}

export function isItemExcluded(
  state: MigrationEngineState,
  bareKey: string,
  detail?: string,
): boolean {
  const norm = normalizeExclusionKey(bareKey);
  if (state.persistedExclusions.has(norm) || state.persistedExclusions.has(bareKey)) return true;
  if (detail && state.persistedExclusions.has(detail)) return true;
  return false;
}

export function recordExcludedItem(
  state: MigrationEngineState,
  bareKey: string,
  countsAsSourceFile: boolean,
): void {
  const norm = normalizeExclusionKey(bareKey);
  state.persistedExclusions.add(norm);
  if (!state.excludedPaths.includes(norm)) {
    state.excludedPaths.push(norm);
  }
  state.result.excludedCount = state.excludedPaths.length;
  if (countsAsSourceFile && !state.excludedFilePaths.includes(norm)) {
    state.excludedFilePaths.push(norm);
  }
}

export function recordConflictOrExclude(input: {
  state: MigrationEngineState;
  bareKey: string;
  detail: string;
  countsAsSourceFile: boolean;
  /** Backup failures must NEVER be excluded (Required #6). */
  excludable?: boolean;
}): boolean {
  const { state, bareKey, detail, countsAsSourceFile } = input;
  if (input.excludable !== false && isItemExcluded(state, bareKey, detail)) {
    recordExcludedItem(state, bareKey, countsAsSourceFile);
    return true;
  }
  state.result.conflictsCount = (state.result.conflictsCount ?? 0) + 1;
  state.conflictPaths.push(detail);
  return false;
}

export function recordUnreadableOrExclude(state: MigrationEngineState, relPath: string): void {
  const norm = normalizeExclusionKey(relPath);
  if (!state.rawUnreadablePaths.includes(norm)) {
    state.rawUnreadablePaths.push(norm);
  }
  if (isItemExcluded(state, norm)) {
    recordExcludedItem(state, norm, true);
    return;
  }
  state.result.unreadableEntries = (state.result.unreadableEntries ?? 0) + 1;
  state.unreadablePaths.push(norm);
}

export async function safeWriteWithSession(input: {
  session: DirFdSession;
  relPath: string;
  content: Buffer;
  state: MigrationEngineState;
  conflictKey: string;
  countsAsSourceFile: boolean;
  isBackupWrite?: boolean;
}): Promise<{ ok: true; outcome: "copied" | "identical" | "conflict" } | { ok: false }> {
  try {
    const outcome = await input.session.write(input.relPath, input.content);
    return { ok: true, outcome };
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    const label = input.isBackupWrite ? "backup failed" : "write failed";
    recordConflictOrExclude({
      state: input.state,
      bareKey: input.conflictKey,
      detail: `${input.conflictKey}: ${label} (${msg})`,
      countsAsSourceFile: input.countsAsSourceFile,
      excludable: !input.isBackupWrite,
    });
    return { ok: false };
  }
}

export async function safeStreamCopy(input: {
  srcSession: DirFdSession;
  srcRelPath: string;
  destSession: DirFdSession;
  destRelPath: string;
  state: MigrationEngineState;
  conflictKey: string;
  countsAsSourceFile: boolean;
  isBackupWrite?: boolean;
}): Promise<
  { ok: true; outcome: "copied" | "identical" | "conflict"; bytesCopied: number } | { ok: false }
> {
  try {
    const res = await input.srcSession.streamCopyTo(
      input.srcRelPath,
      input.destSession,
      input.destRelPath,
    );
    return { ok: true, ...res };
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    const label = input.isBackupWrite ? "backup failed" : "copy failed";
    recordConflictOrExclude({
      state: input.state,
      bareKey: input.conflictKey,
      detail: `${input.conflictKey}: ${label} (${msg})`,
      countsAsSourceFile: input.countsAsSourceFile,
      excludable: !input.isBackupWrite,
    });
    return { ok: false };
  }
}

export async function readSourceBytesOrUnreadable(input: {
  session: DirFdSession;
  relPath: string;
  state: MigrationEngineState;
}): Promise<Buffer | null> {
  try {
    return await input.session.read(input.relPath);
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    recordUnreadableOrExclude(input.state, input.relPath);
    return null;
  }
}

export async function migrateRegistryFile(input: {
  relPath: string;
  devSession: DirFdSession;
  hostSession: DirFdSession;
  backupSession: DirFdSession;
  backupHostPreMergeSession: DirFdSession;
  state: MigrationEngineState;
}): Promise<void> {
  const { relPath, state } = input;
  const raw = await readSourceBytesOrUnreadable({
    session: input.devSession,
    relPath,
    state,
  });
  if (!raw) return;

  const sourceSha256 = sha256Buffer(raw);
  state.digestEntries.push(`paseo:${relPath}:${sourceSha256}`);

  const backupRes = await safeWriteWithSession({
    session: input.backupSession,
    relPath,
    content: raw,
    state,
    conflictKey: relPath,
    countsAsSourceFile: true,
    isBackupWrite: true,
  });
  if (!backupRes.ok) return;

  const priorApplied = state.prior.appliedStagedByKey.get(manifestEntryKey("paseo", relPath));
  if (priorApplied && priorApplied.sourceSha256 === sourceSha256) {
    state.result.filesSkipped += 1;
    state.manifest.push({
      scope: "paseo",
      relPath,
      sourceSha256,
      hostSha256: sourceSha256,
      backupSubdir: "paseo",
      verification: "registry-import",
    });
    return;
  }

  let hostRawBytes: Buffer | undefined;
  try {
    hostRawBytes = await input.hostSession.read(relPath);
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    hostRawBytes = undefined;
  }
  if (hostRawBytes) {
    await safeWriteWithSession({
      session: input.backupHostPreMergeSession,
      relPath,
      content: hostRawBytes,
      state,
      conflictKey: relPath,
      countsAsSourceFile: false,
      isBackupWrite: true,
    });
  }

  const planned = await planProjectRegistryMigration({
    relPath,
    devRawBytes: raw,
    hostRawBytes,
    pathContext: state.pathContext,
    devServerId: state.devServerId,
    hostServerId: state.hostServerId,
    remapPath: state.remapPath,
    staged: state.staged,
    result: state.result,
    excludeSet: state.persistedExclusions,
    recordExcluded: (key) => recordExcludedItem(state, key, false),
    recordConflict: (key, detail) => {
      recordConflictOrExclude({ state, bareKey: key, detail, countsAsSourceFile: false });
    },
  });

  if (planned.added > 0) {
    if (relPath === "projects/projects.json") state.result.projectsMigrated += planned.added;
    else if (relPath === "projects/workspaces.json") {
      state.result.workspacesMigrated = (state.result.workspacesMigrated ?? 0) + planned.added;
    } else if (relPath === "projects/workspace-labels.json") {
      state.result.labelsMigrated = (state.result.labelsMigrated ?? 0) + planned.added;
    }
  } else if (!planned.hadConflicts) {
    state.result.filesSkipped += 1;
  }

  state.manifest.push({
    scope: "paseo",
    relPath,
    sourceSha256,
    hostSha256: sourceSha256,
    backupSubdir: "paseo",
    verification: "registry-import",
  });
}

function resolveAgentProviderMapping(
  providerId: string,
  accountMap: DevAccountMapping,
): { ok: true; mappedProvider: string } | { ok: false; reason: string } {
  const family = managedAccountFamilyForProviderId(providerId);
  if (!family) {
    // Round 6 #4: Non-managed providers must be a known Host built-in provider; never bind to
    // an arbitrary guest-named gateway or custom provider.
    if (isAllowedBuiltinProvider(providerId)) {
      return { ok: true, mappedProvider: providerId };
    }
    return {
      ok: false,
      reason: `references unknown or custom provider "${providerId}" not built into Host`,
    };
  }
  const mapped = accountMap.resolveManagedAccount(family, providerId);
  if (mapped) return { ok: true, mappedProvider: mapped };
  if (accountMap.hasHostManagedAccount(family, providerId)) {
    return { ok: true, mappedProvider: providerId };
  }
  return {
    ok: false,
    reason: `references unmapped Dev-only managed account ${providerId}`,
  };
}

function transcriptFamilyForProvider(providerId: string): TranscriptFamily | null {
  if (providerId === "claude" || providerId.startsWith("claude-account-")) return "claude";
  if (providerId === "codex" || providerId.startsWith("codex-account-")) return "codex";
  if (providerId === "pi") return "pi";
  return null;
}

function recordSessionRefForAgent(
  state: MigrationEngineState,
  agentId: string,
  hostProvider: string,
  remappedCwd: string,
  sessionId?: string,
  sourceProvider?: string,
): void {
  if (!sessionId || !isValidImportedSessionId(hostProvider, sessionId)) return;
  const family = transcriptFamilyForProvider(hostProvider);
  if (!family) return;
  state.migratedSessions.push({
    agentId,
    family,
    sourceProvider,
    hostProvider,
    sessionId,
    remappedCwd,
  });
}

function checkSessionCollisionForAgent(input: {
  relPath: string;
  mappedProvider: string;
  rawSessionId?: string;
  state: MigrationEngineState;
}): { ok: true; validSessionId?: string } | { ok: false } {
  const { rawSessionId, mappedProvider, state, relPath } = input;
  if (typeof rawSessionId !== "string" || rawSessionId.trim().length === 0) {
    return { ok: true };
  }
  if (!isValidImportedSessionId(mappedProvider, rawSessionId)) {
    // Round 6 #1: Invalid sessionId drops persistence (reported in historyDroppedCount at finalize).
    return { ok: true, validSessionId: undefined };
  }
  const key = sessionCompositeKey(mappedProvider, rawSessionId);
  const existingOwner = state.hostAgents.usedSessions.get(key);
  if (existingOwner) {
    recordConflictOrExclude({
      state,
      bareKey: relPath,
      detail: `${relPath}: session "${rawSessionId}" for provider "${mappedProvider}" is already used by Host agent "${existingOwner}"`,
      countsAsSourceFile: true,
    });
    return { ok: false };
  }
  if (state.claimedDevSessions.has(key)) {
    recordConflictOrExclude({
      state,
      bareKey: relPath,
      detail: `${relPath}: duplicate session "${rawSessionId}" for provider "${mappedProvider}" in Dev`,
      countsAsSourceFile: true,
    });
    return { ok: false };
  }
  state.claimedDevSessions.add(key);
  return { ok: true, validSessionId: rawSessionId };
}

/** Names a conversation whose Host copy stays while Dev's differing copy is backup-only. */
function reportKeptFromHost(input: {
  relPath: string;
  sourceSha256: string;
  parsed: StoredAgentRecord;
  state: MigrationEngineState;
}): void {
  const { relPath, sourceSha256, parsed, state } = input;
  state.result.keptFromHostConversations = [
    ...(state.result.keptFromHostConversations ?? []),
    {
      path: relPath,
      ...(typeof parsed.title === "string" ? { title: parsed.title.slice(0, 200) } : {}),
      ...(typeof parsed.updatedAt === "string" ? { devUpdatedAt: parsed.updatedAt } : {}),
      ...(typeof parsed.persistence?.sessionId === "string"
        ? { sessionId: parsed.persistence.sessionId }
        : {}),
      cwd: state.remapPath(parsed.cwd, state.pathContext.projectsRoot).cwd,
      devSha256: sourceSha256,
    },
  ];
}

function handlePriorAppliedAgent(input: {
  relPath: string;
  sourceSha256: string;
  parsed: StoredAgentRecord;
  state: MigrationEngineState;
}): boolean {
  const { relPath, sourceSha256, parsed, state } = input;
  const priorApplied = state.prior.appliedStagedByKey.get(manifestEntryKey("paseo", relPath));
  if (!priorApplied) return false;
  // The Host imported this conversation from an earlier move. If Dev's copy changed since (a
  // Dev that ran again rewrites its records), the Host's stays: staging it again would only be
  // skipped at Host startup as "already exists" and hold up the cutover. Dev's newer copy is in
  // this move's backup, and the item is reported with the others where the Host's was kept.
  const changedSinceImport = priorApplied.sourceSha256 !== sourceSha256;
  if (changedSinceImport) {
    state.result.bothChangedKeptHostCount = (state.result.bothChangedKeptHostCount ?? 0) + 1;
    state.result.bothChangedPaths = [...(state.result.bothChangedPaths ?? []), relPath];
    reportKeptFromHost({ relPath, sourceSha256, parsed, state });
  }
  state.migratedAgentIds.add(parsed.id);
  const providerCheck = resolveAgentProviderMapping(
    priorApplied.importedProvider ?? parsed.provider,
    state.accountMap,
  );
  const mappedCwd =
    priorApplied.importedCwd ?? state.remapPath(parsed.cwd, state.pathContext.projectsRoot).cwd;
  if (providerCheck.ok) {
    recordSessionRefForAgent(
      state,
      parsed.id,
      providerCheck.mappedProvider,
      mappedCwd,
      parsed.persistence?.sessionId,
      isLegacyCodex(parsed.provider) ? parsed.provider : undefined,
    );
  }
  state.result.conversationsSkipped += 1;
  state.result.filesSkipped += 1;
  state.manifest.push(changedSinceImport ? { ...priorApplied, sourceSha256 } : { ...priorApplied });
  return true;
}

/**
 * A Dev conversation whose ID the Host already has, other than from a move read as applied:
 * a conflict, or left out when the owner chose that. Returns true when it was handled.
 */
function handleAgentAlreadyOnHost(input: {
  relPath: string;
  sourceSha256: string;
  parsed: StoredAgentRecord;
  state: MigrationEngineState;
}): boolean {
  const { relPath, parsed, state } = input;
  if (!state.hostAgents.allIds.has(parsed.id) || state.prior.appliedAgentIds.has(parsed.id))
    return false;
  const leftOut = recordConflictOrExclude({
    state,
    bareKey: relPath,
    detail: `${relPath}: agent id "${parsed.id}" already exists on Host`,
    countsAsSourceFile: true,
  });
  // Left out because the Host already has this conversation: the Host's copy is kept and
  // Dev's is backup-only, exactly as when the Host imported it from an earlier move (which
  // this is, whenever that import was not readable as applied, for example while a later
  // import is still pending). The owner is asked about it before a cutover either way.
  if (leftOut) reportKeptFromHost(input);
  return true;
}

function recoveredTitle(parsed: StoredAgentRecord) {
  const reason = isLegacyCodex(parsed.provider) ? "Legacy Codex profile" : "Unavailable workspace";
  return "[" + reason + "] " + (parsed.title ?? parsed.id);
}
function isLegacyCodex(provider: string) {
  return provider === "codex-primary" || provider === "codex-secondary";
}
async function resolveImportTarget(
  state: MigrationEngineState,
  parsed: StoredAgentRecord,
  relPath: string,
) {
  let cwdCheck = await validateImportedHostPath({
    rawPath: parsed.cwd,
    field: "cwd",
    context: state.pathContext,
    remapPath: state.remapPath,
  });
  const recover = state.pathContext.recoverLegacyHistory;
  let archived = false;
  if (!cwdCheck.ok && cwdCheck.unavailable && recover && state.pathContext.projectsRoot) {
    // Never restore an untrusted path. Revalidate the inert archive location on apply too.
    cwdCheck = await validateImportedHostPath({
      rawPath: path.join(state.pathContext.projectsRoot, "Recovered Dev history"),
      field: "cwd",
      context: state.pathContext,
    });
    archived = true;
  }
  if (!cwdCheck.ok) {
    recordConflictOrExclude({
      state,
      bareKey: relPath,
      detail: `${relPath}: ${cwdCheck.reason}`,
      countsAsSourceFile: true,
    });
    return null;
  }
  if (cwdCheck.unremapped) {
    state.result.unremappedPathsCount = (state.result.unremappedPathsCount ?? 0) + 1;
  }

  const legacyCodex = recover && isLegacyCodex(parsed.provider);
  const providerCheck = resolveAgentProviderMapping(
    legacyCodex ? "codex" : parsed.provider,
    state.accountMap,
  );
  if (legacyCodex) archived = true;
  if (!providerCheck.ok) {
    recordConflictOrExclude({
      state,
      bareKey: relPath,
      detail: `${relPath}: ${providerCheck.reason}`,
      countsAsSourceFile: true,
    });
    return null;
  }

  return { cwdCheck, providerCheck, legacyCodex, archived };
}

function importWorkspace(
  state: MigrationEngineState,
  workspaceId: string | undefined,
  relPath: string,
) {
  if (!workspaceId) return { id: undefined, missing: false };
  const id = state.staged.workspaceIdRemap.get(workspaceId) ?? workspaceId;
  if (state.staged.validAgentWorkspaceIds.has(id)) return { id, missing: false };
  if (state.pathContext.recoverLegacyHistory) return { id: undefined, missing: true };
  recordConflictOrExclude({
    state,
    bareKey: relPath,
    detail: `${relPath}: references workspace "${workspaceId}" that was not imported or matched in this run`,
    countsAsSourceFile: true,
  });
  return null;
}

export async function migrateAgentFile(input: {
  relPath: string;
  devSession: DirFdSession;
  backupSession: DirFdSession;
  state: MigrationEngineState;
}): Promise<void> {
  const { relPath, state } = input;
  const raw = await readSourceBytesOrUnreadable({
    session: input.devSession,
    relPath,
    state,
  });
  if (!raw) return;

  // Dev's own system runner: never imported and out of the digest. Its record is still written
  // to the backup first, like any other file: a runner can be a thread the owner talked to.
  if (isDevSystemRunnerAgentRecord(relPath, raw)) {
    await safeWriteWithSession({
      session: input.backupSession,
      relPath,
      content: raw,
      state,
      conflictKey: relPath,
      countsAsSourceFile: false,
      isBackupWrite: true,
    });
    state.result.systemEntriesSkipped = (state.result.systemEntriesSkipped ?? 0) + 1;
    return;
  }

  const sourceSha256 = sha256Buffer(raw);
  state.digestEntries.push(`paseo:${relPath}:${sourceSha256}`);

  const backupRes = await safeWriteWithSession({
    session: input.backupSession,
    relPath,
    content: raw,
    state,
    conflictKey: relPath,
    countsAsSourceFile: true,
    isBackupWrite: true,
  });
  if (!backupRes.ok) return;

  let parsed;
  try {
    parsed = parseStoredAgentRecord(JSON.parse(raw.toString("utf8")) as unknown);
  } catch {
    recordConflictOrExclude({
      state,
      bareKey: relPath,
      detail: `${relPath}: invalid agent record JSON or schema`,
      countsAsSourceFile: true,
    });
    return;
  }

  if (handlePriorAppliedAgent({ relPath, sourceSha256, parsed, state })) return;

  if (handleAgentAlreadyOnHost({ relPath, sourceSha256, parsed, state })) return;

  const target = await resolveImportTarget(state, parsed, relPath);
  if (!target) return;
  const { cwdCheck, providerCheck, legacyCodex } = target;
  let archived = target.archived;
  const sessionCheck = checkSessionCollisionForAgent({
    relPath,
    mappedProvider: providerCheck.mappedProvider,
    rawSessionId: parsed.persistence?.sessionId,
    state,
  });
  if (!sessionCheck.ok) return;

  const workspace = importWorkspace(state, parsed.workspaceId, relPath);
  if (!workspace) return;
  if (workspace.missing) archived = true;
  const mappedWorkspaceId = archived ? undefined : workspace.id;
  if (archived) {
    state.result.recoveredHistoryCount = (state.result.recoveredHistoryCount ?? 0) + 1;
    parsed = {
      ...parsed,
      archivedAt: new Date().toISOString(),
      title: recoveredTitle(parsed),
    };
  }
  if (cwdCheck.remapped) state.result.cwdRemapped += 1;

  // Reserve conversation entry now so journal sidecars attach cleanly; final sanitized JSON is
  // written in finalizePendingAgents AFTER transcripts run so `persistence` is kept ONLY when
  // the referenced transcript was actually copied in this migration or a prior manifest (Round 6 #3).
  state.migratedAgentIds.add(parsed.id);
  if (sessionCheck.validSessionId) {
    recordSessionRefForAgent(
      state,
      parsed.id,
      providerCheck.mappedProvider,
      cwdCheck.value,
      sessionCheck.validSessionId,
      legacyCodex ? parsed.provider : undefined,
    );
  }
  state.stagedConversations.set(parsed.id, {
    agentId: parsed.id,
    stagedAgentRelPath: relPath,
    destAgentRelPath: relPath,
    sidecars: [],
  });
  state.pendingAgents.push({
    relPath,
    sourceSha256,
    parsed,
    cwd: cwdCheck.value,
    mappedProvider: providerCheck.mappedProvider,
    mappedWorkspaceId,
    validSessionId: sessionCheck.validSessionId,
  });
}

/**
 * Stages finalized sanitized agent records after transcript copying has finished, keeping
 * `persistence` ONLY when the referenced session transcript was actually copied in this run
 * or recorded by a prior migration manifest (Round 6 #1, #3).
 */
export async function finalizePendingAgents(input: {
  stagingSession: DirFdSession;
  state: MigrationEngineState;
}): Promise<void> {
  const { state } = input;
  for (const pending of migrationItems(state.pendingAgents, state.onProgress, "stage", "agents")) {
    const allowPersistence = Boolean(
      pending.validSessionId &&
      state.copiedSessions.has(sessionCompositeKey(pending.mappedProvider, pending.validSessionId)),
    );
    const sanitized = sanitizeImportedAgentRecord({
      parsed: pending.parsed,
      cwd: pending.cwd,
      provider: pending.mappedProvider,
      workspaceId: pending.mappedWorkspaceId,
      remappedCwd: pending.cwd,
      allowPersistence,
    });
    if (sanitized.persistenceDroppedReason) {
      state.result.historyDroppedCount = (state.result.historyDroppedCount ?? 0) + 1;
    }

    const stagedBytes = Buffer.from(`${JSON.stringify(sanitized.record, null, 2)}\n`, "utf8");
    const stagedSha = sha256Buffer(stagedBytes);
    const stageRes = await safeWriteWithSession({
      session: input.stagingSession,
      relPath: pending.relPath,
      content: stagedBytes,
      state,
      conflictKey: pending.relPath,
      countsAsSourceFile: true,
    });
    if (!stageRes.ok) {
      state.stagedConversations.delete(pending.parsed.id);
      continue;
    }

    state.result.conversationsMigrated += 1;
    state.result.filesCopied += 1;
    state.result.bytesCopied += stagedBytes.length;
    state.manifest.push({
      scope: "paseo",
      relPath: pending.relPath,
      destRelPath: pending.relPath,
      sourceSha256: pending.sourceSha256,
      hostSha256: stagedSha,
      hostByteLength: stagedBytes.length,
      backupSubdir: "paseo",
      verification: "staged-import",
      agentId: pending.parsed.id,
      importedCwd: pending.cwd,
      importedProvider: pending.mappedProvider,
    });
  }
}

function extractJournalSidecarAgentId(
  relPath: string,
): { ok: true; agentId: string } | { ok: false; reason: string } {
  const prefix = "agent-journals/";
  if (!relPath.startsWith(prefix) || !relPath.endsWith(".json")) {
    return { ok: false, reason: "invalid agent journal filename" };
  }
  const encoded = relPath.slice(prefix.length, -".json".length);
  if (!encoded || encoded.includes("/")) {
    return { ok: false, reason: "invalid agent journal path" };
  }
  try {
    return { ok: true, agentId: decodeURIComponent(encoded) };
  } catch {
    return { ok: false, reason: "malformed percent-encoding in agent journal filename" };
  }
}

export async function migrateSidecarFile(input: {
  bucket: "agent-journals";
  relPath: string;
  devSession: DirFdSession;
  stagingSession: DirFdSession;
  backupSession: DirFdSession;
  state: MigrationEngineState;
}): Promise<void> {
  const { relPath, state } = input;
  const raw = await readSourceBytesOrUnreadable({
    session: input.devSession,
    relPath,
    state,
  });
  if (!raw) return;

  const sourceSha256 = sha256Buffer(raw);
  state.digestEntries.push(`paseo:${relPath}:${sourceSha256}`);

  const backupRes = await safeWriteWithSession({
    session: input.backupSession,
    relPath,
    content: raw,
    state,
    conflictKey: relPath,
    countsAsSourceFile: true,
    isBackupWrite: true,
  });
  if (!backupRes.ok) return;

  const priorApplied = state.prior.appliedStagedByKey.get(manifestEntryKey("paseo", relPath));
  if (priorApplied && priorApplied.sourceSha256 === sourceSha256) {
    state.result.filesSkipped += 1;
    state.manifest.push({ ...priorApplied });
    return;
  }

  const identity = extractJournalSidecarAgentId(relPath);
  if (!identity.ok) {
    recordConflictOrExclude({
      state,
      bareKey: relPath,
      detail: `${relPath}: ${identity.reason}`,
      countsAsSourceFile: true,
    });
    return;
  }

  const kind = "journal" as const;
  const valid = validateAgentSidecar(kind, relPath, identity.agentId, raw);
  if (!valid.ok) {
    recordConflictOrExclude({
      state,
      bareKey: relPath,
      detail: `${relPath}: ${valid.reason}`,
      countsAsSourceFile: true,
    });
    return;
  }

  // Passive journal sidecars travel ONLY with conversations migrated in this run.
  const targetConv = state.stagedConversations.get(identity.agentId);
  if (!targetConv) {
    state.result.filesSkipped += 1;
    state.manifest.push({
      scope: "paseo",
      relPath,
      sourceSha256,
      hostSha256: sourceSha256,
      backupSubdir: "paseo",
      verification: "backup-only",
      agentId: identity.agentId,
    });
    return;
  }

  const stageRes = await safeWriteWithSession({
    session: input.stagingSession,
    relPath,
    content: raw,
    state,
    conflictKey: relPath,
    countsAsSourceFile: true,
  });
  if (!stageRes.ok) return;

  targetConv.sidecars.push({
    kind,
    stagedRelPath: relPath,
    destRelPath: relPath,
  });
  state.result.journalsMigrated += 1;
  state.result.filesCopied += 1;
  state.result.bytesCopied += raw.length;
  state.manifest.push({
    scope: "paseo",
    relPath,
    destRelPath: relPath,
    sourceSha256,
    hostSha256: sourceSha256,
    hostByteLength: raw.length,
    backupSubdir: "paseo",
    verification: "staged-import",
    agentId: identity.agentId,
  });
}

export async function migrateScheduleFile(input: {
  relPath: string;
  devSession: DirFdSession;
  stagingSession: DirFdSession;
  backupSession: DirFdSession;
  state: MigrationEngineState;
}): Promise<void> {
  const { relPath, state } = input;
  const raw = await readSourceBytesOrUnreadable({
    session: input.devSession,
    relPath,
    state,
  });
  if (!raw) return;

  const sourceSha256 = sha256Buffer(raw);
  state.digestEntries.push(`paseo:${relPath}:${sourceSha256}`);

  const backupRes = await safeWriteWithSession({
    session: input.backupSession,
    relPath,
    content: raw,
    state,
    conflictKey: relPath,
    countsAsSourceFile: true,
    isBackupWrite: true,
  });
  if (!backupRes.ok) return;

  const priorApplied = state.prior.appliedStagedByKey.get(manifestEntryKey("paseo", relPath));
  if (priorApplied && priorApplied.sourceSha256 === sourceSha256) {
    state.result.filesSkipped += 1;
    state.manifest.push({ ...priorApplied });
    return;
  }

  let parsed;
  try {
    const check = StoredScheduleSchema.safeParse(JSON.parse(raw.toString("utf8")));
    if (!check.success) {
      recordConflictOrExclude({
        state,
        bareKey: relPath,
        detail: `${relPath}: invalid schedule schema`,
        countsAsSourceFile: true,
      });
      return;
    }
    parsed = check.data;
  } catch {
    recordConflictOrExclude({
      state,
      bareKey: relPath,
      detail: `${relPath}: invalid schedule JSON`,
      countsAsSourceFile: true,
    });
    return;
  }

  // Required #1: Enforce filename equals <id>.json.
  const expectedRelPath = `schedules/${parsed.id}.json`;
  if (relPath !== expectedRelPath) {
    recordConflictOrExclude({
      state,
      bareKey: relPath,
      detail: `${relPath}: schedule filename does not match id "${parsed.id}"`,
      countsAsSourceFile: true,
    });
    return;
  }

  let validatedCwd: string | undefined;
  let mappedProvider: string | undefined;
  if (parsed.target.type === "new-agent") {
    const providerCheck = resolveAgentProviderMapping(
      parsed.target.config.provider,
      state.accountMap,
    );
    if (!providerCheck.ok) {
      recordConflictOrExclude({
        state,
        bareKey: relPath,
        detail: `${relPath}: ${providerCheck.reason}`,
        countsAsSourceFile: true,
      });
      return;
    }
    mappedProvider = providerCheck.mappedProvider;
    const cwdCheck = await validateImportedHostPath({
      rawPath: parsed.target.config.cwd,
      field: "target.config.cwd",
      context: state.pathContext,
      remapPath: state.remapPath,
    });
    if (!cwdCheck.ok && cwdCheck.unavailable && state.pathContext.recoverLegacyHistory) {
      state.result.filesSkipped++;
      state.manifest.push({
        scope: "paseo",
        relPath,
        sourceSha256,
        hostSha256: sourceSha256,
        backupSubdir: "paseo",
        verification: "backup-only",
        scheduleId: parsed.id,
      });
      return;
    }
    if (!cwdCheck.ok) {
      recordConflictOrExclude({
        state,
        bareKey: relPath,
        detail: `${relPath}: ${cwdCheck.reason}`,
        countsAsSourceFile: true,
      });
      return;
    }
    if (cwdCheck.remapped) state.result.cwdRemapped += 1;
    validatedCwd = cwdCheck.value;
  } else if (!state.migratedAgentIds.has(parsed.target.agentId)) {
    // Required #1: Leave out schedules targeting an agent that was not migrated.
    state.result.filesSkipped += 1;
    state.manifest.push({
      scope: "paseo",
      relPath,
      sourceSha256,
      hostSha256: sourceSha256,
      backupSubdir: "paseo",
      verification: "backup-only",
      scheduleId: parsed.id,
    });
    return;
  }

  const wasActive = parsed.status === "active";
  // Required #1 + Round 6 #9: Strict allowlist, [Migrated from Dev] prefix, paused, runs: [].
  const transformed = sanitizeImportedScheduleRecord({ parsed, validatedCwd, mappedProvider });
  const stagedBytes = Buffer.from(`${JSON.stringify(transformed, null, 2)}\n`, "utf8");
  const stagedSha = sha256Buffer(stagedBytes);

  const stageRes = await safeWriteWithSession({
    session: input.stagingSession,
    relPath: expectedRelPath,
    content: stagedBytes,
    state,
    conflictKey: relPath,
    countsAsSourceFile: true,
  });
  if (!stageRes.ok) return;

  state.stagedSchedules.push({
    scheduleId: parsed.id,
    stagedRelPath: expectedRelPath,
    destRelPath: expectedRelPath,
  });
  state.result.schedulesMigrated += 1;
  if (wasActive) {
    state.result.schedulesPaused = (state.result.schedulesPaused ?? 0) + 1;
    state.pausedScheduleNames.push(transformed.name ?? parsed.id);
  }
  state.result.filesCopied += 1;
  state.result.bytesCopied += stagedBytes.length;
  state.manifest.push({
    scope: "paseo",
    relPath,
    destRelPath: expectedRelPath,
    sourceSha256,
    hostSha256: stagedSha,
    hostByteLength: stagedBytes.length,
    backupSubdir: "paseo",
    verification: "staged-import",
    scheduleId: parsed.id,
  });
}

async function matchesHostCopy(session: DirFdSession, destRelPath: string, sha: string) {
  try {
    const host = await session.statHash(destRelPath);
    return host.regular && host.sha256 === sha;
  } catch (error) {
    if (error instanceof DirFdHelperFatalError) throw error;
    return false;
  }
}

export async function migrateDirectOnDemandFile(input: {
  scope: "paseo" | "provider";
  relPath: string;
  destRelPath: string;
  backupSubdir: "paseo" | "provider-home";
  srcSession: DirFdSession;
  destSession: DirFdSession;
  backupSession: DirFdSession;
  state: MigrationEngineState;
  isProviderTranscript?: boolean;
  appliedTranscript?: boolean;
  isUpload?: boolean;
}): Promise<"copied" | "prior-manifest" | "identical" | "skipped"> {
  const { scope, relPath, destRelPath, state } = input;
  let st;
  try {
    st = await input.srcSession.statHash(relPath);
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    recordUnreadableOrExclude(state, relPath);
    return "skipped";
  }
  if (!st.exists || !st.regular || !st.sha256) {
    recordUnreadableOrExclude(state, relPath);
    return "skipped";
  }
  const sourceSha256 = st.sha256;
  state.digestEntries.push(`${scope}:${relPath}:${sourceSha256}`);

  const backupCopy = await safeStreamCopy({
    srcSession: input.srcSession,
    srcRelPath: relPath,
    destSession: input.backupSession,
    destRelPath: relPath,
    state,
    conflictKey: relPath,
    countsAsSourceFile: true,
    isBackupWrite: true,
  });
  if (!backupCopy.ok) return "skipped";

  const prior = state.prior.directByKey.get(manifestEntryKey(scope, relPath));
  if (
    prior &&
    prior.sourceSha256 === sourceSha256 &&
    (prior.destRelPath ?? prior.relPath) === destRelPath
  ) {
    // An applied thread owns its current transcript, including compaction or deletion.
    // Pending imports must still prove their destination matches before binding it.
    if (
      input.appliedTranscript ||
      (await matchesHostCopy(input.destSession, destRelPath, sourceSha256))
    ) {
      state.result.filesSkipped++;
      state.manifest.push({ ...prior });
      return prior.copiedByMigration === false ? "identical" : "prior-manifest";
    }
  }

  const hostCopy = await safeStreamCopy({
    srcSession: input.srcSession,
    srcRelPath: relPath,
    destSession: input.destSession,
    destRelPath,
    state,
    conflictKey: relPath,
    countsAsSourceFile: true,
  });
  if (!hostCopy.ok) return "skipped";

  if (hostCopy.outcome === "conflict") {
    recordConflictOrExclude({
      state,
      bareKey: relPath,
      detail: `${relPath}: Host already has a different file at ${destRelPath}`,
      countsAsSourceFile: true,
    });
    return "skipped";
  }

  if (hostCopy.outcome === "copied") {
    state.result.filesCopied += 1;
    state.result.bytesCopied += hostCopy.bytesCopied;
    if (input.isProviderTranscript) state.result.providerFilesMigrated += 1;
    if (input.isUpload) state.result.uploadsMigrated += 1;
  } else {
    state.result.filesSkipped += 1;
  }

  state.manifest.push({
    scope,
    relPath,
    destRelPath,
    sourceSha256,
    hostSha256: sourceSha256,
    hostByteLength: st.size ?? hostCopy.bytesCopied,
    copiedByMigration: hostCopy.outcome === "copied",
    backupSubdir: input.backupSubdir,
    verification: "sha256",
  });
  return hostCopy.outcome;
}

export async function backupOnlyFile(input: {
  scope: "paseo" | "provider";
  relPath: string;
  backupSubdir: "paseo" | "provider-home";
  srcSession: DirFdSession;
  backupSession: DirFdSession;
  state: MigrationEngineState;
}): Promise<void> {
  const { scope, relPath, state } = input;
  let st;
  try {
    st = await input.srcSession.statHash(relPath);
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    recordUnreadableOrExclude(state, relPath);
    return;
  }
  if (!st.exists || !st.regular || !st.sha256) {
    recordUnreadableOrExclude(state, relPath);
    return;
  }
  state.digestEntries.push(`${scope}:${relPath}:${st.sha256}`);

  const backupCopy = await safeStreamCopy({
    srcSession: input.srcSession,
    srcRelPath: relPath,
    destSession: input.backupSession,
    destRelPath: relPath,
    state,
    conflictKey: relPath,
    countsAsSourceFile: true,
    isBackupWrite: true,
  });
  if (!backupCopy.ok) return;

  state.result.filesSkipped += 1;
  state.manifest.push({
    scope,
    relPath,
    sourceSha256: st.sha256,
    hostSha256: st.sha256,
    hostByteLength: st.size ?? backupCopy.bytesCopied,
    backupSubdir: input.backupSubdir,
    verification: "backup-only",
  });
}

export async function writeStagedImportManifest(input: {
  hostPaseoHome: string;
  importId: string;
  sourceDigest: string;
  staged: StagedRegistryImportState;
  conversations: StagedConversationEntry[];
  schedules: StagedScheduleEntry[];
}): Promise<{ importId: string; bytesWritten: number }> {
  const hasStagedFiles = input.conversations.length > 0 || input.schedules.length > 0;
  const payload: DevRegistryImportPayload = {
    version: 1,
    importId: input.importId,
    sourceDigest: input.sourceDigest,
    ...(hasStagedFiles ? { stagingDirName: input.importId } : {}),
    projects: input.staged.projects,
    ...(input.staged.projectKeyBackfills.length > 0
      ? { projectKeyBackfills: input.staged.projectKeyBackfills }
      : {}),
    workspaces: input.staged.workspaces,
    labels: input.staged.labels,
    ...(input.conversations.length > 0 ? { conversations: input.conversations } : {}),
    ...(input.schedules.length > 0 ? { schedules: input.schedules } : {}),
  };
  const projectsDir = path.join(input.hostPaseoHome, "projects");
  await mkdir(projectsDir, { recursive: true, mode: 0o700 });
  const importPath = path.join(projectsDir, DEV_REGISTRY_IMPORT_FILENAME);
  const tmpPath = `${importPath}.${randomUUID()}.tmp`;
  const bytes = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
  const fh = await open(
    tmpPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
    0o600,
  );
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } finally {
    await fh.close().catch(() => {});
  }
  await rename(tmpPath, importPath);
  return { importId: input.importId, bytesWritten: bytes.length };
}

export function stagingDirPath(hostPaseoHome: string, importId: string): string {
  return path.join(hostPaseoHome, DEV_IMPORT_STAGING_DIR, importId);
}

export async function cleanupStagingDir(hostPaseoHome: string, importId: string): Promise<void> {
  await rm(stagingDirPath(hostPaseoHome, importId), { recursive: true, force: true }).catch(
    () => {},
  );
}

export function computeMigrationSourceDigest(
  digestEntries: string[],
  rawUnreadablePaths: string[],
): string {
  const sortedEntries = [...digestEntries].sort();
  const sortedUnreadable = [...rawUnreadablePaths].sort();
  return createHash("sha256")
    .update(JSON.stringify({ entries: sortedEntries, unreadable: sortedUnreadable }))
    .digest("hex");
}

export { createStagedRegistryImportState, MERGEABLE_PROJECT_REGISTRIES, type ManagedAccountFamily };
