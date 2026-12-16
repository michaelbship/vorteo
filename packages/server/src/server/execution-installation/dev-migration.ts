import { migrationItems, type ReportMigrationProgress } from "./dev-migration-progress.js";
import type { DevMigrationInventory, DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { claudeProjectDirName } from "../agent/providers/claude/project-dir.js";
import type { InstallationConfig } from "./config.js";
import {
  devContainerRunning,
  preserveDevLayer,
  readRegularFileTrimmed,
  resolveDockerHostPath,
  type DevDockerCommand,
} from "./dev-environment-docker.js";
import { DevEnvironmentConflict, type DevContainerTarget } from "./dev-environment-state.js";
import { loadDevAccountMapping, type ManagedAccountFamily } from "./dev-migration-accounts.js";
import {
  checkPython3Available,
  closeDirFdSessions,
  DirFdHelperFatalError,
  openDirFdSession,
  type DirFdSession,
  type DirFdSessionOptions,
  type Python3Availability,
} from "./dev-migration-dirfd.js";
import {
  backupOnlyFile,
  cleanupStagingDir,
  computeMigrationSourceDigest,
  createInitialMigrationResult,
  createStagedRegistryImportState,
  finalizePendingAgents,
  isWriteOrBackupFailureDetail,
  loadPersistedExclusions,
  loadPriorMigrationContext,
  MERGEABLE_PROJECT_REGISTRIES,
  migrateAgentFile,
  migrateDirectOnDemandFile,
  migrateRegistryFile,
  migrateScheduleFile,
  migrateSidecarFile,
  normalizeExclusionKey,
  recordUnreadableOrExclude,
  savePersistedExclusions,
  scanHostAgentIds,
  sessionCompositeKey,
  stagingDirPath,
  writeStagedImportManifest,
  type MigratedSessionRef,
  type MigrationEngineState,
  type TranscriptFamily,
} from "./dev-migration-engine.js";
import {
  createImportedPathValidationContext,
  isDevSystemRunnerAgentRecord,
  mayBeDevSystemRunnerAgentRecord,
} from "./dev-migration-paths.js";
import {
  verifyMigrationReceiptAndBackup as verifyReceiptAndBackupImpl,
  type DevMigrationManifestEntry,
  type StoredDevMigrationReceipt,
} from "./dev-migration-verify.js";

export type { DevMigrationManifestEntry } from "./dev-migration-verify.js";
export { checkPython3Available, type Python3Availability } from "./dev-migration-dirfd.js";

const execFileAsync = promisify(execFile);

interface ProjectBind {
  destination: string;
  source: string;
}
export interface DevMigrationSource {
  projectBinds?: ProjectBind[];
  kind: "bind-mount" | "docker-cp" | "unavailable";
  unavailableReason?: "container-absent" | "no-bind-mount";
  devHome?: string;
  devPaseoHome?: string;
}

/**
 * Inert conversation and session state buckets only, ordered so registries plan first
 * (populating project/workspace remaps), then agents (populating migratedAgentIds),
 * then per-conversation sidecars, schedules, and direct on-demand uploads/attachments.
 * Explicitly omits `creations/` (ephemeral idempotency receipts) and all executable/config/credential dirs.
 */
const PASEO_MIGRATE_DIRS = [
  "projects",
  "agents",
  "agent-journals",
  "message-queues",
  "agent-requests",
  "agent-switch-history",
  "schedules",
  "uploads",
  "message-queue-attachments",
] as const;

type PaseoMigrateBucket = (typeof PASEO_MIGRATE_DIRS)[number];

const PROVIDER_TRANSCRIPT_DIRS = [
  path.join(".claude", "projects"),
  path.join(".codex", "sessions"),
  path.join(".codex", "archived_sessions"),
  ...["codex-primary", "codex-secondary"].flatMap((name) => [
    path.join(name, "sessions"),
    path.join(name, "archived_sessions"),
  ]),
  path.join(".pi", "agent", "sessions"),
] as const;

const MANAGED_ACCOUNT_TRANSCRIPT_ROOTS: ReadonlyArray<{
  family: ManagedAccountFamily;
  accountsDir: string;
  transcriptSubdir: string;
}> = [
  { family: "claude", accountsDir: "claude-accounts", transcriptSubdir: "projects" },
  { family: "codex", accountsDir: "codex-accounts", transcriptSubdir: "sessions" },
  { family: "codex", accountsDir: "codex-accounts", transcriptSubdir: "archived_sessions" },
];

const CONTAINER_CWD_PREFIXES = ["/workspace", "/home/paseo/projects", "/home/paseo"] as const;

interface WalkFileEntry {
  relPath: string;
  size: number;
  mtimeMs: number;
}

interface WalkOutcome {
  files: WalkFileEntry[];
  symlinksSkipped: number;
  unreadableEntries: number;
  unreadablePaths: string[];
  nonInertSkipped: number;
}

async function safeDirectoryExists(dirPath: string): Promise<boolean> {
  try {
    const st = await lstat(dirPath);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

async function walkInertFilesNoFollow(
  rootDir: string,
  relPrefix: string,
  filter: (relPath: string) => boolean,
): Promise<WalkOutcome> {
  const out: WalkOutcome = {
    files: [],
    symlinksSkipped: 0,
    unreadableEntries: 0,
    unreadablePaths: [],
    nonInertSkipped: 0,
  };
  let rootSt;
  try {
    rootSt = await lstat(rootDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return out;
    out.unreadableEntries += 1;
    out.unreadablePaths.push(relPrefix || ".");
    return out;
  }
  if (rootSt.isSymbolicLink()) {
    out.symlinksSkipped += 1;
    return out;
  }
  if (!rootSt.isDirectory()) return out;

  let entries;
  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch {
    out.unreadableEntries += 1;
    out.unreadablePaths.push(relPrefix || ".");
    return out;
  }

  for (const entry of entries) {
    if (entry.name === "." || entry.name === "..") continue;
    const fullPath = path.join(rootDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    let st;
    try {
      st = await lstat(fullPath);
    } catch {
      out.unreadableEntries += 1;
      out.unreadablePaths.push(relPath);
      continue;
    }
    if (st.isSymbolicLink()) {
      out.symlinksSkipped += 1;
      continue;
    }
    if (st.isDirectory()) {
      const nested = await walkInertFilesNoFollow(fullPath, relPath, filter);
      out.files.push(...nested.files);
      out.symlinksSkipped += nested.symlinksSkipped;
      out.unreadableEntries += nested.unreadableEntries;
      out.nonInertSkipped += nested.nonInertSkipped;
      out.unreadablePaths.push(...nested.unreadablePaths);
      continue;
    }
    if (!st.isFile()) {
      out.symlinksSkipped += 1;
      continue;
    }
    if (!filter(relPath)) {
      out.nonInertSkipped += 1;
      continue;
    }
    out.files.push({ relPath, size: Number(st.size), mtimeMs: Math.trunc(st.mtimeMs) });
  }
  return out;
}

async function resolveProjectsRoot(
  hostPaseoHome: string,
  overrideRoot?: string | null,
): Promise<string | undefined> {
  let candidate = overrideRoot;
  if (!candidate) {
    try {
      const raw = await readFile(path.join(hostPaseoHome, "projects-folder.json"), "utf8");
      const parsed = JSON.parse(raw) as { root?: unknown; folder?: unknown; path?: unknown };
      if (typeof parsed.root === "string") candidate = parsed.root;
      else if (typeof parsed.folder === "string") candidate = parsed.folder;
      else if (typeof parsed.path === "string") candidate = parsed.path;
    } catch {
      return undefined;
    }
  }
  if (!candidate || !path.isAbsolute(candidate)) return undefined;
  try {
    const st = await stat(candidate);
    if (!st.isDirectory()) return undefined;
    return await realpath(candidate);
  } catch {
    return undefined;
  }
}

export async function resolveDevMigrationSource(
  config: InstallationConfig,
): Promise<DevMigrationSource> {
  const containerDir = config.deployment?.containerDirectory;
  const candidateHome =
    config.deployment?.containerHome ??
    (containerDir ? path.join(containerDir, "data", "home") : undefined);
  if (candidateHome && (await safeDirectoryExists(candidateHome))) {
    const paseoSubdir = path.join(candidateHome, ".paseo");
    const devPaseoHome = (await safeDirectoryExists(paseoSubdir)) ? paseoSubdir : candidateHome;
    return {
      kind: "bind-mount",
      devHome: candidateHome,
      devPaseoHome,
    };
  }
  return { kind: "unavailable" };
}

interface DockerMountInfo {
  Type?: unknown;
  Source?: unknown;
  Destination?: unknown;
}

async function inspectContainerMounts(
  target: DevContainerTarget,
  run: DevDockerCommand,
): Promise<DockerMountInfo[]> {
  let rawMounts: string;
  try {
    rawMounts = await run(target, [
      "container",
      "inspect",
      "--format",
      "{{json .Mounts}}",
      target.containerId,
    ]);
  } catch (err) {
    if (err instanceof DevEnvironmentConflict) throw err;
    throw new DevEnvironmentConflict(
      "Could not inspect the Dev container's mounts in Docker. Verify Docker is running and retry.",
    );
  }
  let mounts: unknown;
  try {
    mounts = JSON.parse(rawMounts);
  } catch {
    throw new DevEnvironmentConflict(
      "Docker returned unreadable mount metadata for the Dev container; cannot verify Dev data location.",
    );
  }
  if (!Array.isArray(mounts)) {
    throw new DevEnvironmentConflict(
      "Docker returned unexpected mount metadata for the Dev container; cannot verify Dev data location.",
    );
  }
  return mounts as DockerMountInfo[];
}

async function addProjectBind(binds: ProjectBind[], destination: string, rawSource: string) {
  if (!destination.startsWith("/") || destination === "/") return;
  const source = await resolveDockerHostPath(rawSource);
  // An inaccessible nested mount still masks its parent.
  binds.push({
    destination: path.posix.resolve(destination),
    source: source ? await realpath(source) : "",
  });
}

export async function resolveDevMigrationSourceFromContainer(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  expectedServerId?: string;
}): Promise<DevMigrationSource> {
  const mounts = await inspectContainerMounts(input.target, input.run);

  const projectBinds: ProjectBind[] = [];
  let homeBind: string | undefined;
  let paseoBind: string | undefined;
  let sawUnresolvableBind = false;
  for (const item of mounts) {
    if (item?.Type !== "bind" || typeof item.Source !== "string") continue;
    if (item.Destination === "/home/paseo") {
      homeBind = await resolveDockerHostPath(item.Source);
      if (!homeBind) sawUnresolvableBind = true;
    } else if (item.Destination === "/home/paseo/.paseo") {
      paseoBind = await resolveDockerHostPath(item.Source);
      if (!paseoBind) sawUnresolvableBind = true;
    } else if (typeof item.Destination === "string") {
      await addProjectBind(projectBinds, item.Destination, item.Source);
    }
  }

  let devHome: string | undefined;
  let devPaseoHome: string | undefined;
  if (homeBind) {
    const paseoSubdir = path.join(homeBind, ".paseo");
    devHome = homeBind;
    devPaseoHome = paseoBind ?? ((await safeDirectoryExists(paseoSubdir)) ? paseoSubdir : homeBind);
  } else if (paseoBind) {
    devPaseoHome = paseoBind;
  }
  if (!devPaseoHome) {
    if (sawUnresolvableBind) {
      throw new DevEnvironmentConflict(
        "The Dev container has a /home/paseo bind mount whose Host directory is not currently accessible. Restore access to that directory and rescan before continuing.",
      );
    }
    return { kind: "unavailable", unavailableReason: "no-bind-mount" };
  }

  if (input.expectedServerId) {
    const diskServerId = await readRegularFileTrimmed(path.join(devPaseoHome, "server-id"));
    if (diskServerId && diskServerId !== input.expectedServerId) {
      throw new DevEnvironmentConflict(
        "The Dev container's bind-mounted data directory belongs to a different server identity.",
      );
    }
  }
  return {
    kind: "bind-mount",
    projectBinds,
    ...(devHome ? { devHome } : {}),
    devPaseoHome,
  };
}

export function resolveHostPaseoHome(config: InstallationConfig): string {
  const configured = config.deployment?.hostHome ?? config.host.startupValidation?.home;
  if (!configured) {
    throw new DevEnvironmentConflict("Host data directory is not configured on this installation.");
  }
  return configured;
}

function emptyInventory(
  sourceKind: DevMigrationInventory["sourceKind"],
  unavailableReason?: DevMigrationSource["unavailableReason"],
): DevMigrationInventory {
  return {
    sourceKind,
    ...(sourceKind === "unavailable" && unavailableReason ? { unavailableReason } : {}),
    sourceDigest: createHash("sha256").update(sourceKind).digest("hex"),
    conversations: 0,
    newConversations: 0,
    alreadyOnHostConversations: 0,
    journals: 0,
    requests: 0,
    uploads: 0,
    creations: 0,
    projects: 0,
    schedules: 0,
    messageQueues: 0,
    providerFiles: 0,
    totalBytes: 0,
    symlinksSkipped: 0,
    unreadableEntries: 0,
    unreadablePaths: [],
    nonInertSkipped: 0,
  };
}

function addPaseoBucketCount(
  inv: DevMigrationInventory,
  bucket: PaseoMigrateBucket,
  count: number,
): void {
  switch (bucket) {
    case "agent-journals":
      inv.journals += count;
      break;
    case "agent-requests":
    case "agent-switch-history":
      inv.requests += count;
      break;
    case "uploads":
    case "message-queue-attachments":
      inv.uploads += count;
      break;
    case "projects":
      inv.projects += count;
      break;
    case "schedules":
      inv.schedules += count;
      break;
    case "message-queues":
      inv.messageQueues = (inv.messageQueues ?? 0) + count;
      break;
    default:
      break;
  }
}

function filterForPaseoBucket(bucket: PaseoMigrateBucket): (rel: string) => boolean {
  if (bucket === "projects") {
    return (rel) => MERGEABLE_PROJECT_REGISTRIES.has(rel);
  }
  if (bucket === "agent-switch-history") {
    return (rel) => rel.endsWith(".segment.jsonl") || rel.endsWith(".json");
  }
  if (bucket === "uploads" || bucket === "message-queue-attachments") {
    return () => true;
  }
  return (rel) => rel.endsWith(".json");
}

interface ManagedAccountTranscriptFile {
  family: ManagedAccountFamily;
  accountsDir: string;
  devAccountId: string;
  relPath: string;
  innerRelPath: string;
}

async function walkManagedAccountTranscripts(devPaseoHome: string): Promise<{
  files: ManagedAccountTranscriptFile[];
  symlinksSkipped: number;
  unreadableEntries: number;
  unreadablePaths: string[];
  nonInertSkipped: number;
}> {
  const out = {
    files: [] as ManagedAccountTranscriptFile[],
    symlinksSkipped: 0,
    unreadableEntries: 0,
    unreadablePaths: [] as string[],
    nonInertSkipped: 0,
  };
  for (const root of MANAGED_ACCOUNT_TRANSCRIPT_ROOTS) {
    const accountsRoot = path.join(devPaseoHome, root.accountsDir);
    let entries;
    try {
      const st = await lstat(accountsRoot);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      entries = await readdir(accountsRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === "." || entry.name === "..") continue;
      const accountPath = path.join(accountsRoot, entry.name);
      let st;
      try {
        st = await lstat(accountPath);
      } catch {
        out.unreadableEntries += 1;
        out.unreadablePaths.push(`${root.accountsDir}/${entry.name}`);
        continue;
      }
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      const prefix = `${root.accountsDir}/${entry.name}/${root.transcriptSubdir}`;
      const walk = await walkInertFilesNoFollow(
        path.join(accountPath, root.transcriptSubdir),
        prefix,
        (rel) => rel.endsWith(".jsonl"),
      );
      out.symlinksSkipped += walk.symlinksSkipped;
      out.unreadableEntries += walk.unreadableEntries;
      out.nonInertSkipped += walk.nonInertSkipped;
      out.unreadablePaths.push(...walk.unreadablePaths);
      for (const file of walk.files) {
        const innerRelPath = file.relPath.slice(`${root.accountsDir}/${entry.name}/`.length);
        out.files.push({
          family: root.family,
          accountsDir: root.accountsDir,
          devAccountId: entry.name,
          relPath: file.relPath,
          innerRelPath,
        });
      }
    }
  }
  return out;
}

async function inspectManagedAccountTranscripts(input: {
  onProgress?: ReportMigrationProgress;
  devPaseoHome: string;
  devPaseoSession: DirFdSession;
  inv: DevMigrationInventory;
  digestEntries: string[];
  unreadablePaths: string[];
}): Promise<void> {
  const walk = await walkManagedAccountTranscripts(input.devPaseoHome);
  input.inv.symlinksSkipped += walk.symlinksSkipped;
  input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + walk.unreadableEntries;
  input.inv.nonInertSkipped = (input.inv.nonInertSkipped ?? 0) + walk.nonInertSkipped;
  input.unreadablePaths.push(...walk.unreadablePaths);
  for (const file of migrationItems(walk.files, input.onProgress, "scan", "managed")) {
    let st;
    try {
      st = await input.devPaseoSession.statHash(file.relPath);
    } catch (err) {
      if (err instanceof DirFdHelperFatalError) throw err;
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      input.unreadablePaths.push(file.relPath);
      continue;
    }
    if (!st.exists || !st.regular || !st.sha256) {
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      input.unreadablePaths.push(file.relPath);
      continue;
    }
    input.inv.providerFiles += 1;
    input.inv.totalBytes += st.size ?? 0;
    input.digestEntries.push(`paseo:${file.relPath}:${st.sha256}`);
  }
}

// A single total keeps transcript progress from restarting at each account.
async function walkProviderTranscripts(devHome: string, onWalk: (walk: WalkOutcome) => void) {
  const files: { file: WalkFileEntry; normalizedRel: string }[] = [];
  for (const rel of PROVIDER_TRANSCRIPT_DIRS) {
    const normalizedRel = rel.split(path.sep).join("/");
    const walk = await walkInertFilesNoFollow(path.join(devHome, rel), normalizedRel, (fileRel) =>
      fileRel.endsWith(".jsonl"),
    );
    onWalk(walk);
    for (const file of walk.files) files.push({ file, normalizedRel });
  }
  return files;
}

async function inspectProviderTranscripts(input: {
  onProgress?: ReportMigrationProgress;
  devHome: string;
  devHomeSession: DirFdSession;
  inv: DevMigrationInventory;
  digestEntries: string[];
  unreadablePaths: string[];
}): Promise<void> {
  const files = await walkProviderTranscripts(input.devHome, (walk) => {
    input.inv.symlinksSkipped += walk.symlinksSkipped;
    input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + walk.unreadableEntries;
    input.inv.nonInertSkipped = (input.inv.nonInertSkipped ?? 0) + walk.nonInertSkipped;
    input.unreadablePaths.push(...walk.unreadablePaths);
  });
  for (const { file } of migrationItems(files, input.onProgress, "scan", "sessions")) {
    let st;
    try {
      st = await input.devHomeSession.statHash(file.relPath);
    } catch (err) {
      if (err instanceof DirFdHelperFatalError) throw err;
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      input.unreadablePaths.push(file.relPath);
      continue;
    }
    if (!st.exists || !st.regular || !st.sha256) {
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      input.unreadablePaths.push(file.relPath);
      continue;
    }
    input.inv.providerFiles += 1;
    input.inv.totalBytes += st.size ?? 0;
    input.digestEntries.push(`provider:${file.relPath}:${st.sha256}`);
  }
}

async function inspectPaseoBucket(input: {
  onProgress?: ReportMigrationProgress;
  devPaseoHome: string;
  hostPaseoHome: string;
  devPaseoSession: DirFdSession;
  dir: PaseoMigrateBucket;
  inv: DevMigrationInventory;
  digestEntries: string[];
  unreadablePaths: string[];
}): Promise<void> {
  const walk = await walkInertFilesNoFollow(
    path.join(input.devPaseoHome, input.dir),
    input.dir,
    filterForPaseoBucket(input.dir),
  );
  input.inv.symlinksSkipped += walk.symlinksSkipped;
  input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + walk.unreadableEntries;
  input.inv.nonInertSkipped = (input.inv.nonInertSkipped ?? 0) + walk.nonInertSkipped;
  input.unreadablePaths.push(...walk.unreadablePaths);

  let readableCount = 0;
  for (const file of migrationItems(walk.files, input.onProgress, "scan", input.dir)) {
    let st;
    try {
      st = await input.devPaseoSession.statHash(file.relPath);
    } catch (err) {
      if (err instanceof DirFdHelperFatalError) throw err;
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      input.unreadablePaths.push(file.relPath);
      continue;
    }
    if (!st.exists || !st.regular || !st.sha256) {
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      input.unreadablePaths.push(file.relPath);
      continue;
    }
    // Dev's own system runner records are skipped by the move and left out of the digest and
    // the counts, by the same rule the move applies.
    if (input.dir === "agents" && mayBeDevSystemRunnerAgentRecord(file.relPath)) {
      const raw = await input.devPaseoSession.read(file.relPath).catch((err: unknown) => {
        if (err instanceof DirFdHelperFatalError) throw err;
        return null;
      });
      if (raw && isDevSystemRunnerAgentRecord(file.relPath, raw)) continue;
    }
    readableCount += 1;
    input.inv.totalBytes += st.size ?? 0;
    input.digestEntries.push(`paseo:${file.relPath}:${st.sha256}`);
    if (input.dir === "agents") {
      const hostTarget = path.join(input.hostPaseoHome, file.relPath);
      const existsOnHost = await stat(hostTarget)
        .then(() => true)
        .catch(() => false);
      if (existsOnHost) input.inv.alreadyOnHostConversations += 1;
      else input.inv.newConversations += 1;
    }
  }

  if (input.dir === "agents") {
    input.inv.conversations += readableCount;
  } else {
    addPaseoBucketCount(input.inv, input.dir, readableCount);
  }
}

export async function inspectLegacyDevData(input: {
  onProgress?: ReportMigrationProgress;
  source: DevMigrationSource;
  hostPaseoHome: string;
  dirFdOptions?: Pick<DirFdSessionOptions, "timeoutMs" | "helperScriptOverride">;
  python3Check?: () => Promise<Python3Availability>;
}): Promise<DevMigrationInventory> {
  const inv = emptyInventory(input.source.kind, input.source.unavailableReason);
  const py = await (input.python3Check ?? checkPython3Available)();
  if (!py.available) {
    inv.python3Missing = true;
    inv.python3Detail = py.detail;
    return inv;
  }
  if (input.source.kind === "unavailable" || !input.source.devPaseoHome) return inv;
  if (!input.source.devHome) {
    inv.homeTranscriptsUnavailable = true;
  }

  const digestEntries: string[] = [];
  const unreadablePaths: string[] = [];
  let devPaseoSession: DirFdSession | undefined;
  let devHomeSession: DirFdSession | undefined;

  try {
    devPaseoSession = await openDirFdSession(input.source.devPaseoHome, input.dirFdOptions);
    devHomeSession = input.source.devHome
      ? await openDirFdSession(input.source.devHome, input.dirFdOptions)
      : undefined;

    for (const dir of PASEO_MIGRATE_DIRS) {
      await inspectPaseoBucket({
        onProgress: input.onProgress,
        devPaseoHome: input.source.devPaseoHome,
        hostPaseoHome: input.hostPaseoHome,
        devPaseoSession,
        dir,
        inv,
        digestEntries,
        unreadablePaths,
      });
    }

    await inspectManagedAccountTranscripts({
      onProgress: input.onProgress,
      devPaseoHome: input.source.devPaseoHome,
      devPaseoSession,
      inv,
      digestEntries,
      unreadablePaths,
    });

    if (input.source.devHome && devHomeSession) {
      await inspectProviderTranscripts({
        onProgress: input.onProgress,
        devHome: input.source.devHome,
        devHomeSession,
        inv,
        digestEntries,
        unreadablePaths,
      });
    }
  } finally {
    await closeDirFdSessions([devPaseoSession, devHomeSession]);
  }

  const sortedUnreadable = [...unreadablePaths].sort();
  inv.unreadablePaths = sortedUnreadable;
  inv.sourceDigest = computeMigrationSourceDigest(digestEntries, sortedUnreadable);
  return inv;
}

export function remapContainerCwd(
  cwd: string,
  resolvedHostProjectsRoot?: string,
  binds: readonly ProjectBind[] = [],
): { cwd: string; remapped: boolean } {
  if (!resolvedHostProjectsRoot || !cwd.startsWith("/") || cwd.includes("\0")) {
    return { cwd, remapped: false };
  }
  const normalizedContainer = path.posix.normalize(cwd);
  let match: ProjectBind | undefined;
  for (const bind of binds) {
    if (
      (normalizedContainer === bind.destination ||
        normalizedContainer.startsWith(bind.destination + "/")) &&
      (!match || bind.destination.length > match.destination.length)
    )
      match = bind;
  }
  if (match) {
    if (!match.source) return { cwd: "", remapped: false };
    // The caller still validates the resolved path against the Host projects root.
    return {
      cwd: path.join(match.source, normalizedContainer.slice(match.destination.length)),
      remapped: true,
    };
  }
  for (const prefix of CONTAINER_CWD_PREFIXES) {
    if (normalizedContainer === prefix) {
      return { cwd: resolvedHostProjectsRoot, remapped: true };
    }
    if (normalizedContainer.startsWith(`${prefix}/`)) {
      const suffix = normalizedContainer.slice(prefix.length + 1);
      const mapped = path.resolve(resolvedHostProjectsRoot, suffix);
      const rel = path.relative(resolvedHostProjectsRoot, mapped);
      if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
        return { cwd: mapped, remapped: true };
      }
    }
  }
  return { cwd, remapped: false };
}

async function migratePaseoBucket(input: {
  devPaseoHome: string;
  devSession: DirFdSession;
  hostSession: DirFdSession;
  stagingSession: DirFdSession;
  backupSession: DirFdSession;
  backupHostPreMergeSession: DirFdSession;
  dir: PaseoMigrateBucket;
  state: MigrationEngineState;
}): Promise<void> {
  const walk = await walkInertFilesNoFollow(
    path.join(input.devPaseoHome, input.dir),
    input.dir,
    filterForPaseoBucket(input.dir),
  );
  input.state.result.symlinksRejected += walk.symlinksSkipped;
  for (const unreadable of walk.unreadablePaths) {
    recordUnreadableOrExclude(input.state, unreadable);
  }

  for (const file of migrationItems(walk.files, input.state.onProgress, "copy", input.dir)) {
    switch (input.dir) {
      case "projects":
        await migrateRegistryFile({
          relPath: file.relPath,
          devSession: input.devSession,
          hostSession: input.hostSession,
          backupSession: input.backupSession,
          backupHostPreMergeSession: input.backupHostPreMergeSession,
          state: input.state,
        });
        break;
      case "agents":
        await migrateAgentFile({
          relPath: file.relPath,
          devSession: input.devSession,
          backupSession: input.backupSession,
          state: input.state,
        });
        break;
      case "agent-journals":
        await migrateSidecarFile({
          bucket: input.dir,
          relPath: file.relPath,
          devSession: input.devSession,
          stagingSession: input.stagingSession,
          backupSession: input.backupSession,
          state: input.state,
        });
        break;
      case "agent-switch-history":
        // Round 6 #8: profileSwitches are dropped by the sanitizer, so keep switch-history backup-only.
        await backupOnlyFile({
          scope: "paseo",
          relPath: file.relPath,
          backupSubdir: "paseo",
          srcSession: input.devSession,
          backupSession: input.backupSession,
          state: input.state,
        });
        input.state.result.switchHistorySkippedCount =
          (input.state.result.switchHistorySkippedCount ?? 0) + 1;
        break;
      case "message-queues":
      case "message-queue-attachments":
      case "agent-requests":
        // B1: Message queues and agent-requests stay backup-only so nothing queued executes on Host boot.
        await backupOnlyFile({
          scope: "paseo",
          relPath: file.relPath,
          backupSubdir: "paseo",
          srcSession: input.devSession,
          backupSession: input.backupSession,
          state: input.state,
        });
        break;
      case "schedules":
        await migrateScheduleFile({
          relPath: file.relPath,
          devSession: input.devSession,
          stagingSession: input.stagingSession,
          backupSession: input.backupSession,
          state: input.state,
        });
        break;
      case "uploads":
        await migrateDirectOnDemandFile({
          scope: "paseo",
          relPath: file.relPath,
          destRelPath: file.relPath,
          backupSubdir: "paseo",
          srcSession: input.devSession,
          destSession: input.hostSession,
          backupSession: input.backupSession,
          state: input.state,
          isUpload: true,
        });
        break;
    }
  }
}

const SAFE_CODEX_DATE_DIR_RE = /^\d{4}\/\d{2}\/\d{2}$/;

function matchMigratedSessionForTranscript(input: {
  family: TranscriptFamily;
  hostProvider: string;
  fileName: string;
  sessions: readonly MigratedSessionRef[];
}): MigratedSessionRef | undefined {
  for (const ref of input.sessions) {
    if (
      ref.family !== input.family ||
      (ref.sourceProvider ?? ref.hostProvider) !== input.hostProvider
    )
      continue;
    const exact = `${ref.sessionId}.jsonl`;
    if (input.family === "claude") {
      if (input.fileName === exact) return ref;
    } else if (input.family === "codex") {
      if (input.fileName === exact || input.fileName.endsWith(`-${exact}`)) return ref;
    } else if (
      input.fileName === exact ||
      input.fileName.endsWith(`_${exact}`) ||
      input.fileName.endsWith(`-${exact}`)
    ) {
      return ref;
    }
  }
  return undefined;
}

async function resolveSafeTranscriptDest(input: {
  family: TranscriptFamily;
  basePrefix: string;
  relPath: string;
  session: MigratedSessionRef;
  hostRoot: string;
}): Promise<string> {
  const leaf = path.posix.basename(input.relPath);
  if (input.family === "claude") {
    // Required #7: Derive Claude project folder from the agent's remapped cwd, never guest folder names.
    let encodedDir = await claudeProjectDirName(input.session.remappedCwd);
    // Resolve only a project alias to a sibling. The descriptor-bound copy reopens
    // the canonical relative path without following any link, even after a swap.
    const projects = path.join(input.hostRoot, input.basePrefix);
    const alias = path.join(projects, encodedDir);
    const resolved = await realpath(alias).catch(() => undefined);
    if (
      resolved &&
      path.dirname(resolved) === projects &&
      path.basename(resolved).startsWith("-")
    ) {
      encodedDir = path.basename(resolved);
    }
    return `${input.basePrefix}/${encodedDir}/${input.session.sessionId}.jsonl`;
  }
  if (input.family === "codex") {
    const inner = input.relPath.startsWith(`${input.basePrefix}/`)
      ? input.relPath.slice(input.basePrefix.length + 1)
      : leaf;
    const parent = path.posix.dirname(inner);
    return SAFE_CODEX_DATE_DIR_RE.test(parent)
      ? `${input.basePrefix}/${parent}/${leaf}`
      : `${input.basePrefix}/${leaf}`;
  }
  const safeSlug = `--${input.session.remappedCwd.replace(/^\/+/, "").replace(/[^a-zA-Z0-9._-]/g, "-")}--`;
  return `${input.basePrefix}/${safeSlug}/${leaf}`;
}

async function migrateManagedAccountTranscripts(input: {
  devPaseoHome: string;
  devSession: DirFdSession;
  hostSession: DirFdSession;
  backupSession: DirFdSession;
  state: MigrationEngineState;
}): Promise<void> {
  const walk = await walkManagedAccountTranscripts(input.devPaseoHome);
  input.state.result.symlinksRejected += walk.symlinksSkipped;
  for (const unreadable of walk.unreadablePaths) {
    recordUnreadableOrExclude(input.state, unreadable);
  }
  for (const file of migrationItems(walk.files, input.state.onProgress, "copy", "managed")) {
    const mappedAccountId = input.state.accountMap.resolveManagedAccount(
      file.family,
      file.devAccountId,
    );
    if (!mappedAccountId) {
      input.state.unmappedAccountIds.add(file.devAccountId);
      await backupOnlyFile({
        scope: "paseo",
        relPath: file.relPath,
        backupSubdir: "paseo",
        srcSession: input.devSession,
        backupSession: input.backupSession,
        state: input.state,
      });
      continue;
    }
    const matchedSession = matchMigratedSessionForTranscript({
      family: file.family,
      hostProvider: mappedAccountId,
      fileName: path.posix.basename(file.relPath),
      sessions: input.state.migratedSessions,
    });
    if (!matchedSession) {
      // Required #7: Unreferenced transcripts stay in backup only and are never planted on Host.
      await backupOnlyFile({
        scope: "paseo",
        relPath: file.relPath,
        backupSubdir: "paseo",
        srcSession: input.devSession,
        backupSession: input.backupSession,
        state: input.state,
      });
      continue;
    }
    const subdir = file.innerRelPath.split("/")[0]!;
    const destRelPath = await resolveSafeTranscriptDest({
      family: file.family,
      basePrefix: `${file.accountsDir}/${mappedAccountId}/${subdir}`,
      relPath: `${file.accountsDir}/${mappedAccountId}/${file.innerRelPath}`,
      hostRoot: input.state.pathContext.hostPaseoHome,
      session: matchedSession,
    });
    const copyOutcome = await migrateDirectOnDemandFile({
      scope: "paseo",
      relPath: file.relPath,
      destRelPath,
      backupSubdir: "paseo",
      srcSession: input.devSession,
      destSession: input.hostSession,
      backupSession: input.backupSession,
      state: input.state,
      isProviderTranscript: true,
      appliedTranscript: input.state.prior.appliedAgentIds.has(matchedSession.agentId),
    });
    if (copyOutcome === "copied" || copyOutcome === "prior-manifest") {
      input.state.copiedSessions.add(
        sessionCompositeKey(matchedSession.hostProvider, matchedSession.sessionId),
      );
    }
  }
}

function familyForProviderTranscriptDir(normalizedRel: string): TranscriptFamily {
  if (normalizedRel.startsWith(".claude/")) return "claude";
  if (normalizedRel.startsWith(".codex/") || normalizedRel.startsWith("codex-")) return "codex";
  return "pi";
}

async function migrateProviderTranscripts(input: {
  hostOsHome: string;
  devHome: string;
  devHomeSession: DirFdSession;
  hostOsSession: DirFdSession;
  backupProviderSession: DirFdSession;
  state: MigrationEngineState;
}): Promise<void> {
  const files = await walkProviderTranscripts(input.devHome, (walk) => {
    input.state.result.symlinksRejected += walk.symlinksSkipped;
    for (const unreadable of walk.unreadablePaths) {
      recordUnreadableOrExclude(input.state, unreadable);
    }
  });
  for (const { file, normalizedRel } of migrationItems(
    files,
    input.state.onProgress,
    "copy",
    "sessions",
  )) {
    const family = familyForProviderTranscriptDir(normalizedRel);
    const matchedSession = matchMigratedSessionForTranscript({
      family,
      hostProvider: normalizedRel.startsWith("codex-") ? normalizedRel.split("/")[0]! : family,
      fileName: path.posix.basename(file.relPath),
      sessions: input.state.migratedSessions,
    });
    if (!matchedSession) {
      // Required #7: Copy ONLY sessions referenced by a migrated agent; keep the rest in backup.
      await backupOnlyFile({
        scope: "provider",
        relPath: file.relPath,
        backupSubdir: "provider-home",
        srcSession: input.devHomeSession,
        backupSession: input.backupProviderSession,
        state: input.state,
      });
      continue;
    }
    const destRelPath = await resolveSafeTranscriptDest({
      family,
      basePrefix: normalizedRel.startsWith("codex-") ? ".codex/archived_sessions" : normalizedRel,
      relPath: file.relPath,
      hostRoot: input.hostOsHome,
      session: matchedSession,
    });
    const copyOutcome = await migrateDirectOnDemandFile({
      scope: "provider",
      relPath: file.relPath,
      destRelPath,
      backupSubdir: "provider-home",
      srcSession: input.devHomeSession,
      destSession: input.hostOsSession,
      backupSession: input.backupProviderSession,
      state: input.state,
      isProviderTranscript: true,
      appliedTranscript: input.state.prior.appliedAgentIds.has(matchedSession.agentId),
    });
    if (copyOutcome === "copied" || copyOutcome === "prior-manifest") {
      input.state.copiedSessions.add(
        sessionCompositeKey(matchedSession.hostProvider, matchedSession.sessionId),
      );
    }
  }
}

async function finalizeStagedImportIfClean(input: {
  hostPaseoHome: string;
  stagingImportId: string;
  sourceDigest: string;
  runState: MigrationEngineState;
}): Promise<string | undefined> {
  const { runState } = input;
  const stagedConversations = Array.from(runState.stagedConversations.values());
  const hasStagedImport =
    runState.staged.projects.length +
      runState.staged.projectKeyBackfills.length +
      runState.staged.workspaces.length +
      runState.staged.labels.length +
      stagedConversations.length +
      runState.stagedSchedules.length >
    0;
  const isClean =
    (runState.result.conflictsCount ?? 0) === 0 && (runState.result.unreadableEntries ?? 0) === 0;
  if (!hasStagedImport || !isClean) {
    await cleanupStagingDir(input.hostPaseoHome, input.stagingImportId);
    return undefined;
  }
  const written = await writeStagedImportManifest({
    hostPaseoHome: input.hostPaseoHome,
    importId: input.stagingImportId,
    sourceDigest: input.sourceDigest,
    staged: runState.staged,
    conversations: stagedConversations,
    schedules: runState.stagedSchedules,
  });
  runState.result.stagedImportId = written.importId;
  runState.result.registryImportPending = true;
  return written.importId;
}

async function writeMigrationReceiptAtomic(
  receiptPath: string,
  receipt: StoredDevMigrationReceipt,
): Promise<void> {
  const tempReceipt = `${receiptPath}.${randomUUID()}`;
  const receiptBody = `${JSON.stringify(receipt, null, 2)}\n`;
  const rfd = await open(
    tempReceipt,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
    0o600,
  );
  try {
    await rfd.writeFile(receiptBody);
    await rfd.sync();
  } finally {
    await rfd.close().catch(() => {});
  }
  // Keep the exact previous receipt alongside the new one, even on repeated retries.
  await link(receiptPath, receiptPath + "." + randomUUID() + ".previous").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    },
  );
  await rename(tempReceipt, receiptPath);
}

async function assertMigrationPreconditions(
  source: DevMigrationSource,
  python3Check?: () => Promise<Python3Availability>,
): Promise<string> {
  const py = await (python3Check ?? checkPython3Available)();
  if (!py.available) {
    throw new DevEnvironmentConflict(
      py.detail ?? "Python 3 is required for Dev data migration on this Host.",
    );
  }
  if (source.kind === "unavailable" || !source.devPaseoHome) {
    throw new DevEnvironmentConflict(
      "Legacy Dev data directory could not be located on this Host. Verify Dev mounts before migrating.",
    );
  }
  return source.devPaseoHome;
}

function resolveNextPersistedExclusions(input: {
  existing: Set<string>;
  priorReceipt?: Partial<StoredDevMigrationReceipt>;
  excludeConflictPaths?: readonly string[];
  excludeAllConflicts?: boolean;
  clearExcludedPaths?: readonly string[];
  resetExclusions?: boolean;
}): Set<string> {
  const next = input.resetExclusions ? new Set<string>() : new Set(input.existing);
  for (const item of input.clearExcludedPaths ?? []) {
    if (item.trim().length > 0) next.delete(normalizeExclusionKey(item));
  }
  for (const item of input.excludeConflictPaths ?? []) {
    if (item.trim().length > 0) next.add(normalizeExclusionKey(item));
  }
  if (input.excludeAllConflicts) {
    // Required #6: Restrict "leave out all current conflicts" strictly to the keys shown in the
    // previous receipt, never auto-excluding unseen failures or write/backup failures.
    for (const detail of input.priorReceipt?.result?.conflictPaths ?? []) {
      if (!isWriteOrBackupFailureDetail(detail)) {
        next.add(normalizeExclusionKey(detail));
      }
    }
    for (const unreadable of input.priorReceipt?.result?.unreadablePaths ?? []) {
      next.add(normalizeExclusionKey(unreadable));
    }
  }
  return next;
}

export async function migrateLegacyDevData(input: {
  onProgress?: ReportMigrationProgress;
  recoverLegacyHistory?: boolean;
  source: DevMigrationSource;
  hostPaseoHome: string;
  hostOsHome?: string;
  stateDir: string;
  backupBaseDir: string;
  hostProjectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
  excludeConflictPaths?: readonly string[];
  excludeAllConflicts?: boolean;
  clearExcludedPaths?: readonly string[];
  resetExclusions?: boolean;
  dirFdOptions?: Pick<DirFdSessionOptions, "timeoutMs" | "helperScriptOverride">;
  python3Check?: () => Promise<Python3Availability>;
}): Promise<{ result: DevMigrationResult; backupDir: string; receiptPath: string }> {
  const devPaseoHome = await assertMigrationPreconditions(input.source, input.python3Check);

  const migratedAt = new Date().toISOString();
  const timestamp = migratedAt.replace(/[-:.]/g, "");
  const backupDir = path.join(input.backupBaseDir, timestamp);
  await mkdir(backupDir, { recursive: true, mode: 0o700 });

  const receiptPath = path.join(input.stateDir, "dev-migration-receipt.json");
  const prior = await loadPriorMigrationContext(receiptPath, input.hostPaseoHome);
  const existingExclusions = await loadPersistedExclusions(input.hostPaseoHome);
  const persistedExclusions = resolveNextPersistedExclusions({
    existing: existingExclusions,
    priorReceipt: prior.priorReceipt,
    excludeConflictPaths: input.excludeConflictPaths,
    excludeAllConflicts: input.excludeAllConflicts,
    clearExcludedPaths: input.clearExcludedPaths,
    resetExclusions: input.resetExclusions,
  });

  const projectsRoot = await resolveProjectsRoot(
    input.hostPaseoHome,
    input.hostProjectsRoot ?? prior.priorReceipt?.hostProjectsRoot,
  );
  const pathContext = await createImportedPathValidationContext({
    projectsRoot,
    hostPaseoHome: input.hostPaseoHome,
  });
  pathContext.recoverLegacyHistory = Boolean(projectsRoot && input.recoverLegacyHistory);
  const accountMap = await loadDevAccountMapping({
    stateDir: input.stateDir,
    hostPaseoHome: input.hostPaseoHome,
    devServerId: input.devServerId,
    hostServerId: input.hostServerId,
  });

  const conflictPaths: string[] = [];
  const unreadablePaths: string[] = [];
  const rawUnreadablePaths: string[] = [];
  const excludedPaths: string[] = [];
  const excludedFilePaths: string[] = [];
  const pausedScheduleNames: string[] = [];
  const result = createInitialMigrationResult({
    homeTranscriptsUnavailable: !input.source.devHome,
    conflictPaths,
    unreadablePaths,
    excludedPaths,
    pausedScheduleNames,
  });

  const staged = createStagedRegistryImportState();
  const stagingImportId = randomUUID();
  const hostOsHome = input.hostOsHome ?? os.homedir();
  const shouldMigrateProviders = Boolean(
    input.source.devHome && path.resolve(input.source.devHome) !== path.resolve(hostOsHome),
  );

  let stagedImportId: string | undefined;
  let devSession: DirFdSession | undefined;
  let hostSession: DirFdSession | undefined;
  let stagingSession: DirFdSession | undefined;
  let backupPaseoSession: DirFdSession | undefined;
  let backupHostPreMergeSession: DirFdSession | undefined;
  let devHomeSession: DirFdSession | undefined;
  let hostOsSession: DirFdSession | undefined;
  let backupProviderSession: DirFdSession | undefined;
  const manifest: DevMigrationManifestEntry[] = [];
  const digestEntries: string[] = [];
  const migratedAgentIds = new Set<string>(prior.appliedAgentIds);
  for (const wsId of prior.appliedWorkspaceIds) {
    staged.validAgentWorkspaceIds.add(wsId);
  }
  for (const [fromId, toId] of prior.appliedWorkspaceIdRemap) {
    staged.workspaceIdRemap.set(fromId, toId);
  }

  try {
    devSession = await openDirFdSession(devPaseoHome, input.dirFdOptions);
    hostSession = await openDirFdSession(input.hostPaseoHome, {
      ...input.dirFdOptions,
      createRoot: true,
    });
    stagingSession = await openDirFdSession(stagingDirPath(input.hostPaseoHome, stagingImportId), {
      ...input.dirFdOptions,
      createRoot: true,
    });
    backupPaseoSession = await openDirFdSession(path.join(backupDir, "paseo"), {
      ...input.dirFdOptions,
      createRoot: true,
    });
    backupHostPreMergeSession = await openDirFdSession(
      path.join(backupDir, "host-pre-merge", "paseo"),
      { ...input.dirFdOptions, createRoot: true },
    );
    if (shouldMigrateProviders) {
      devHomeSession = await openDirFdSession(input.source.devHome!, input.dirFdOptions);
      hostOsSession = await openDirFdSession(hostOsHome, {
        ...input.dirFdOptions,
        createRoot: true,
      });
      backupProviderSession = await openDirFdSession(path.join(backupDir, "provider-home"), {
        ...input.dirFdOptions,
        createRoot: true,
      });
    }

    const hostAgents = await scanHostAgentIds(
      input.hostPaseoHome,
      hostSession,
      prior.appliedAgentIds,
    );
    const runState: MigrationEngineState = {
      onProgress: (progress) =>
        input.onProgress?.({
          ...progress,
          filesProcessed: digestEntries.length,
          conversations: migratedAgentIds.size,
          bytesCopied: result.bytesCopied,
        }),
      pathContext,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      accountMap,
      hostAgents,
      prior,
      persistedExclusions,
      remapPath: (raw, root) => remapContainerCwd(raw, root, input.source.projectBinds),
      staged,
      stagingImportId,
      stagedConversations: new Map(),
      pendingAgents: [],
      stagedSchedules: [],
      migratedAgentIds,
      migratedSessions: [],
      claimedDevSessions: new Set<string>(),
      copiedSessions: new Set<string>(),
      result,
      conflictPaths,
      unreadablePaths,
      rawUnreadablePaths,
      excludedPaths,
      excludedFilePaths,
      pausedScheduleNames,
      unmappedAccountIds: new Set<string>(),
      manifest,
      digestEntries,
    };

    for (const dir of PASEO_MIGRATE_DIRS) {
      await migratePaseoBucket({
        devPaseoHome,
        devSession,
        hostSession,
        stagingSession,
        backupSession: backupPaseoSession,
        backupHostPreMergeSession,
        dir,
        state: runState,
      });
    }

    await migrateManagedAccountTranscripts({
      devPaseoHome,
      devSession,
      hostSession,
      backupSession: backupPaseoSession,
      state: runState,
    });

    if (shouldMigrateProviders && devHomeSession && hostOsSession && backupProviderSession) {
      await migrateProviderTranscripts({
        hostOsHome,
        devHome: input.source.devHome!,
        devHomeSession,
        hostOsSession,
        backupProviderSession,
        state: runState,
      });
    }

    // Round 6 #1, #3: Stage finalized sanitized agent records AFTER transcript copying so
    // `persistence` is retained ONLY when the referenced transcript was actually copied.
    await finalizePendingAgents({
      stagingSession,
      state: runState,
    });

    const unmappedList = Array.from(runState.unmappedAccountIds).sort();
    result.unmappedAccountsCount = unmappedList.length;
    result.unmappedAccountIds = unmappedList;

    result.sourceDigest = computeMigrationSourceDigest(digestEntries, rawUnreadablePaths);
    runState.onProgress({ phase: "finish", group: "receipt", processed: 0, total: 1 });
    stagedImportId = await finalizeStagedImportIfClean({
      hostPaseoHome: input.hostPaseoHome,
      stagingImportId,
      sourceDigest: result.sourceDigest,
      runState,
    });
  } finally {
    await closeDirFdSessions([
      devSession,
      hostSession,
      stagingSession,
      backupPaseoSession,
      backupHostPreMergeSession,
      devHomeSession,
      hostOsSession,
      backupProviderSession,
    ]);
  }

  await savePersistedExclusions(input.hostPaseoHome, persistedExclusions);
  await writeMigrationReceiptAtomic(receiptPath, {
    version: 1,
    migratedAt,
    sourceKind: input.source.kind,
    sourceDigest: result.sourceDigest,
    backupDir,
    hostProjectsRoot: projectsRoot ?? null,
    ...(stagedImportId ? { stagedImportId } : {}),
    ...(migratedAgentIds.size > 0 ? { migratedAgentIds: Array.from(migratedAgentIds).sort() } : {}),
    ...(staged.validAgentWorkspaceIds.size > 0
      ? { validAgentWorkspaceIds: Array.from(staged.validAgentWorkspaceIds).sort() }
      : {}),
    ...(staged.workspaceIdRemap.size > 0
      ? { workspaceIdRemap: Object.fromEntries(staged.workspaceIdRemap) }
      : {}),
    ...(excludedFilePaths.length > 0 ? { excludedPaths: excludedFilePaths } : {}),
    manifest,
    result,
  });

  return { result, backupDir, receiptPath };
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
  return verifyReceiptAndBackupImpl(input);
}

export interface VerifiedWorkerPayload {
  dir: string;
  version: string;
  assetName: string;
  binarySha256: string;
  installScriptSha256: string;
}

export interface LiveWorkerDoctorReport {
  ok: boolean;
  liveReachable: boolean;
  nodeId: string;
  fingerprint: string;
  profile: string;
  version?: string;
  live?: {
    ok?: boolean;
    nodeId?: string;
    fingerprint?: string;
    profile?: string;
  };
}

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

export async function resolveHostPinnedVersion(config?: InstallationConfig): Promise<string> {
  const candidates = [
    config?.deployment?.sourceDirectory
      ? path.join(config.deployment.sourceDirectory, "package.json")
      : undefined,
    path.join(PACKAGE_ROOT, "package.json"),
  ].filter((p): p is string => Boolean(p));

  for (const pkgPath of candidates) {
    try {
      const parsed = JSON.parse(await readFile(pkgPath, "utf8")) as { version?: unknown };
      if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
        return parsed.version.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  throw new DevEnvironmentConflict("Unable to determine the pinned Vorteo release version.");
}

function sha256Buffer(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(trimmed);
    if (match) {
      map.set(match[2].trim(), match[1].toLowerCase());
    }
  }
  return map;
}

export async function verifyStagedPayloadDir(
  dir: string,
  assetName: string,
  expectedVersion: string,
): Promise<VerifiedWorkerPayload | null> {
  if (!(await safeDirectoryExists(dir))) return null;
  const versionPath = path.join(dir, "VERSION");
  const sumsPath = path.join(dir, "SHA256SUMS.txt");
  const assetPath = path.join(dir, assetName);
  const installScriptPath = path.join(dir, "install-node.sh");

  const [hasVer, hasSums, hasAsset, hasScript] = await Promise.all([
    stat(versionPath).then(
      () => true,
      () => false,
    ),
    stat(sumsPath).then(
      () => true,
      () => false,
    ),
    stat(assetPath).then(
      () => true,
      () => false,
    ),
    stat(installScriptPath).then(
      () => true,
      () => false,
    ),
  ]);
  if (!hasVer && !hasSums && !hasAsset && !hasScript) return null;
  if (!hasVer || !hasSums || !hasAsset || !hasScript) {
    throw new DevEnvironmentConflict(
      `Incomplete worker payload bundle at ${dir}: requires VERSION, SHA256SUMS.txt, install-node.sh, and ${assetName}.`,
    );
  }

  const fileVersion = (await readFile(versionPath, "utf8")).trim();
  if (fileVersion !== expectedVersion) {
    throw new DevEnvironmentConflict(
      `Worker payload version mismatch at ${dir} (expected ${expectedVersion}, found ${fileVersion}).`,
    );
  }

  const sums = parseSha256Sums(await readFile(sumsPath, "utf8"));
  const expectedAssetSha = sums.get(assetName);
  const expectedScriptSha = sums.get("install-node.sh");
  if (!expectedAssetSha || !expectedScriptSha) {
    throw new DevEnvironmentConflict(
      `Worker payload SHA256SUMS.txt at ${dir} must include both ${assetName} and install-node.sh.`,
    );
  }

  const [assetBytes, scriptBytes] = await Promise.all([
    readFile(assetPath),
    readFile(installScriptPath),
  ]);
  const actualAssetSha = sha256Buffer(assetBytes);
  const actualScriptSha = sha256Buffer(scriptBytes);
  if (actualAssetSha !== expectedAssetSha) {
    throw new DevEnvironmentConflict(
      `Worker payload checksum mismatch for ${assetName} at ${dir}.`,
    );
  }
  if (actualScriptSha !== expectedScriptSha) {
    throw new DevEnvironmentConflict(
      `Worker payload checksum mismatch for install-node.sh at ${dir}.`,
    );
  }

  return {
    dir,
    version: expectedVersion,
    assetName,
    binarySha256: actualAssetSha,
    installScriptSha256: actualScriptSha,
  };
}

async function buildPinnedPayloadFromSource(input: {
  sourceDir: string;
  stateDir: string;
  targetOs: "linux";
  targetArch: "arm64" | "amd64";
  pinnedVersion: string;
}): Promise<VerifiedWorkerPayload | null> {
  const goModuleDir = path.join(input.sourceDir, "tools", "vorteo-node");
  const scriptSrc = path.join(input.sourceDir, "scripts", "vorteo-node", "install-node.sh");
  const hasSource = await Promise.all([
    stat(path.join(goModuleDir, "go.mod")).then(
      () => true,
      () => false,
    ),
    stat(scriptSrc).then(
      () => true,
      () => false,
    ),
  ]);
  if (!hasSource[0] || !hasSource[1]) return null;

  const assetName = `vorteo-node-${input.targetOs}-${input.targetArch}`;
  const stageDir = path.join(
    input.stateDir,
    "worker-payloads",
    input.pinnedVersion,
    `${input.targetOs}-${input.targetArch}`,
  );
  const existing = await verifyStagedPayloadDir(stageDir, assetName, input.pinnedVersion).catch(
    () => null,
  );
  if (existing) return existing;

  await mkdir(stageDir, { recursive: true, mode: 0o700 });
  const assetPath = path.join(stageDir, assetName);
  const scriptDst = path.join(stageDir, "install-node.sh");

  try {
    await execFileAsync(
      "go",
      [
        "build",
        "-trimpath",
        "-ldflags",
        `-s -w -X github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon.BuildVersion=${input.pinnedVersion}`,
        "-o",
        assetPath,
        "./cmd/vorteo-node",
      ],
      {
        cwd: goModuleDir,
        env: {
          ...process.env,
          GOOS: input.targetOs,
          GOARCH: input.targetArch,
          CGO_ENABLED: "0",
        },
        timeout: 120_000,
      },
    );
  } catch (err) {
    throw new DevEnvironmentConflict(
      `Failed to build version-pinned worker payload ${input.pinnedVersion} (${input.targetOs}/${input.targetArch}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  await copyFile(scriptSrc, scriptDst);
  await chmod(assetPath, 0o755);
  await chmod(scriptDst, 0o755);
  const [assetSha, scriptSha] = await Promise.all([
    readFile(assetPath).then(sha256Buffer),
    readFile(scriptDst).then(sha256Buffer),
  ]);
  await writeFile(path.join(stageDir, "VERSION"), `${input.pinnedVersion}\n`, { mode: 0o600 });
  await writeFile(
    path.join(stageDir, "SHA256SUMS.txt"),
    `${assetSha}  ${assetName}\n${scriptSha}  install-node.sh\n`,
    { mode: 0o600 },
  );

  const verified = await verifyStagedPayloadDir(stageDir, assetName, input.pinnedVersion);
  if (!verified) {
    throw new DevEnvironmentConflict("Failed to verify newly staged worker payload bundle.");
  }
  return verified;
}

export async function resolvePinnedWorkerPayload(input: {
  config?: InstallationConfig;
  stateDir: string;
  targetOs: "linux";
  targetArch: "arm64" | "amd64";
  pinnedVersion: string;
  workerPayloadDir?: string;
}): Promise<VerifiedWorkerPayload> {
  const assetName = `vorteo-node-${input.targetOs}-${input.targetArch}`;
  const candidateDirs = [
    input.workerPayloadDir,
    process.env.VORTEO_WORKER_PAYLOAD_DIR,
    input.config?.deployment?.installRoot
      ? path.join(input.config.deployment.installRoot, "worker-payloads", input.pinnedVersion)
      : undefined,
    input.config?.deployment?.installRoot
      ? path.join(input.config.deployment.installRoot, "worker-payloads")
      : undefined,
    input.config?.deployment?.sourceDirectory
      ? path.join(input.config.deployment.sourceDirectory, "dist", "vorteo-worker")
      : undefined,
  ].filter((d): d is string => Boolean(d));

  for (const dir of candidateDirs) {
    const verified = await verifyStagedPayloadDir(dir, assetName, input.pinnedVersion);
    if (verified) return verified;
  }

  const sourceDir = input.config?.deployment?.sourceDirectory;
  if (sourceDir) {
    const built = await buildPinnedPayloadFromSource({
      sourceDir,
      stateDir: input.stateDir,
      targetOs: input.targetOs,
      targetArch: input.targetArch,
      pinnedVersion: input.pinnedVersion,
    });
    if (built) return built;
  }

  throw new DevEnvironmentConflict(
    `No version-pinned verifiable worker payload found for ${assetName} (version ${input.pinnedVersion}). Stage VERSION, SHA256SUMS.txt, install-node.sh, and ${assetName} in the Host worker payload directory and retry.`,
  );
}

export function buildContainerNodeBootstrapCommand(
  profile: "full-user" | "scoped-user",
  pinnedVersion?: string,
): string {
  const rootsFlag = profile === "scoped-user" ? " --roots /workspace,/home/paseo" : "";
  const versionFlag = pinnedVersion ? ` --version ${pinnedVersion}` : "";
  return [
    `bash <payload-dir>/install-node.sh --payload-dir <payload-dir>${versionFlag} --profile ${profile}${rootsFlag} --listen 0.0.0.0:9443 --no-service`,
    `vorteo-node doctor --live --expect-profile ${profile}`,
  ].join(" && ");
}

function parseContainerPlatform(unameOut: string): {
  targetOs: "linux";
  targetArch: "arm64" | "amd64";
} {
  const parts = unameOut.trim().split(/\s+/);
  const osPart = (parts[0] ?? "").toLowerCase();
  const archPart = (parts[1] ?? "").toLowerCase();
  if (osPart !== "linux") {
    throw new DevEnvironmentConflict(
      `Unsupported Dev container OS: ${unameOut.trim() || "unknown"}.`,
    );
  }
  if (archPart === "aarch64" || archPart === "arm64") {
    return { targetOs: "linux", targetArch: "arm64" };
  }
  if (archPart === "x86_64" || archPart === "amd64") {
    return { targetOs: "linux", targetArch: "amd64" };
  }
  throw new DevEnvironmentConflict(
    `Unsupported Dev container architecture: ${unameOut.trim() || "unknown"}.`,
  );
}

interface ContainerSupervision {
  supervisorConf: string;
  workerUser: string;
  workerHome: string;
  workerStateDir: string;
}

async function detectContainerSupervision(
  target: DevContainerTarget,
  run: DevDockerCommand,
): Promise<ContainerSupervision> {
  const confOut = await run(target, [
    "exec",
    target.containerId,
    "sh",
    "-lc",
    "if [ -f /etc/personal-tailscale/supervisord.conf ]; then echo /etc/personal-tailscale/supervisord.conf; elif [ -f /etc/supervisor/supervisord.conf ]; then echo /etc/supervisor/supervisord.conf; fi",
  ]);
  const supervisorConf = confOut.trim();
  if (!supervisorConf) {
    throw new DevEnvironmentConflict(
      "Could not locate supervisord.conf inside the Dev container; refusing cutover before stopping legacy Dev.",
    );
  }
  const hasPaseoUser = await run(target, [
    "exec",
    target.containerId,
    "sh",
    "-lc",
    "id -u paseo >/dev/null 2>&1 && echo yes || echo no",
  ])
    .then((o) => o.trim() === "yes")
    .catch(() => false);

  const workerUser = hasPaseoUser ? "paseo" : "root";
  const workerHome = hasPaseoUser ? "/home/paseo" : "/root";
  return {
    supervisorConf,
    workerUser,
    workerHome,
    workerStateDir: `${workerHome}/.vorteo-node`,
  };
}

async function installPinnedWorkerInContainer(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  payload: VerifiedWorkerPayload;
  profile: "full-user" | "scoped-user";
  supervision: ContainerSupervision;
}): Promise<string> {
  const stageInContainer = `/tmp/vorteo-worker-payload-${randomUUID()}`;
  await input.run(input.target, [
    "exec",
    input.target.containerId,
    "mkdir",
    "-p",
    "-m",
    "0700",
    stageInContainer,
  ]);
  try {
    await input.run(input.target, [
      "cp",
      `${input.payload.dir}/.`,
      `${input.target.containerId}:${stageInContainer}/`,
    ]);
    const installArgs = [
      "exec",
      input.target.containerId,
      "bash",
      `${stageInContainer}/install-node.sh`,
      "--payload-dir",
      stageInContainer,
      "--version",
      input.payload.version,
      "--sha256",
      input.payload.binarySha256,
      "--profile",
      input.profile,
      ...(input.profile === "scoped-user" ? ["--roots", "/workspace,/home/paseo"] : []),
      "--listen",
      "0.0.0.0:9443",
      "--state",
      input.supervision.workerStateDir,
      "--bin",
      "/usr/local/bin/vorteo-node",
      "--no-service",
    ];
    await input.run(input.target, installArgs);

    if (input.supervision.workerUser === "paseo") {
      await input.run(input.target, [
        "exec",
        input.target.containerId,
        "sh",
        "-lc",
        `chown -R paseo:paseo "${input.supervision.workerStateDir}" && chmod 700 "${input.supervision.workerStateDir}"`,
      ]);
    }
    const verOut = await input.run(input.target, [
      "exec",
      input.target.containerId,
      "/usr/local/bin/vorteo-worker",
      "version",
    ]);
    if (!verOut.includes(input.payload.version)) {
      throw new DevEnvironmentConflict(
        `Installed worker version check failed (expected ${input.payload.version}, got ${verOut.trim() || "empty"}).`,
      );
    }
    return "/usr/local/bin/vorteo-worker";
  } finally {
    await input
      .run(input.target, ["exec", input.target.containerId, "rm", "-rf", stageInContainer])
      .catch(() => "");
  }
}

async function configureSupervisedWorker(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  supervision: ContainerSupervision;
  workerBin: string;
}): Promise<void> {
  const { supervisorConf, workerUser, workerHome, workerStateDir } = input.supervision;
  const block = [
    "# BEGIN VORTEO-WORKER",
    "[program:vorteo-worker]",
    `command=${input.workerBin} serve --state ${workerStateDir}`,
    `user=${workerUser}`,
    `environment=HOME="${workerHome}",VORTEO_NODE_STATE="${workerStateDir}"`,
    "priority=25",
    "autostart=true",
    "autorestart=unexpected",
    "startsecs=2",
    "startretries=3",
    "stopwaitsecs=15",
    "stopasgroup=true",
    "killasgroup=true",
    "stdout_logfile=/dev/stdout",
    "stdout_logfile_maxbytes=0",
    "stderr_logfile=/dev/stderr",
    "stderr_logfile_maxbytes=0",
    "# END VORTEO-WORKER",
  ].join("\n");

  const blockB64 = Buffer.from(block, "utf8").toString("base64");
  const updateScript = [
    "import base64, os, re, sys",
    "conf_path, b64 = sys.argv[1], sys.argv[2]",
    "block = base64.b64decode(b64).decode('utf-8')",
    "with open(conf_path, 'r', encoding='utf-8') as f:",
    "    text = f.read()",
    "pattern = re.compile(r'\\n?# BEGIN VORTEO-WORKER[\\s\\S]*?# END VORTEO-WORKER\\n?', re.M)",
    "text = pattern.sub('\\n', text).rstrip() + '\\n\\n' + block + '\\n'",
    "tmp = conf_path + '.vorteo-worker.tmp'",
    "with open(tmp, 'w', encoding='utf-8') as f:",
    "    f.write(text)",
    "os.replace(tmp, conf_path)",
  ].join("\n");

  await input.run(input.target, [
    "exec",
    input.target.containerId,
    "python3",
    "-I",
    "-B",
    "-c",
    updateScript,
    supervisorConf,
    blockB64,
  ]);
  await input.run(input.target, [
    "exec",
    input.target.containerId,
    "supervisorctl",
    "-c",
    supervisorConf,
    "reread",
  ]);
  await input.run(input.target, [
    "exec",
    input.target.containerId,
    "supervisorctl",
    "-c",
    supervisorConf,
    "update",
  ]);
}

/**
 * Removes the supervised worker's block and unloads it, so a container that is restarted after
 * a failed conversion never boots a Node daemon beside the legacy Dev service. Best effort: the
 * caller is already reporting a failure.
 */
async function removeSupervisedWorker(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  supervisorConf: string;
}): Promise<void> {
  const script = [
    "import os, re, sys",
    "conf_path = sys.argv[1]",
    "with open(conf_path, 'r', encoding='utf-8') as f:",
    "    text = f.read()",
    "pattern = re.compile(r'\\n?# BEGIN VORTEO-WORKER[\\s\\S]*?# END VORTEO-WORKER\\n?', re.M)",
    "stripped = pattern.sub('\\n', text).rstrip() + '\\n'",
    "if stripped != text:",
    "    tmp = conf_path + '.vorteo-worker.tmp'",
    "    with open(tmp, 'w', encoding='utf-8') as f:",
    "        f.write(stripped)",
    "    os.replace(tmp, conf_path)",
  ].join("\n");
  const exec = (...args: string[]) =>
    input.run(input.target, ["exec", input.target.containerId, ...args]).catch(() => "");
  await exec("supervisorctl", "-c", input.supervisorConf, "stop", "vorteo-worker");
  await exec("python3", "-I", "-B", "-c", script, input.supervisorConf);
  await exec("supervisorctl", "-c", input.supervisorConf, "reread");
  await exec("supervisorctl", "-c", input.supervisorConf, "update");
}

export function parseLiveWorkerDoctorOutput(
  rawOut: string,
  expectedProfile: string,
): LiveWorkerDoctorReport {
  const trimmed = rawOut.trim();
  if (!trimmed) {
    throw new DevEnvironmentConflict("Worker live health probe returned empty diagnostics.");
  }
  let parsed: LiveWorkerDoctorReport;
  try {
    parsed = JSON.parse(trimmed) as LiveWorkerDoctorReport;
  } catch {
    throw new DevEnvironmentConflict("Worker live health probe did not return valid JSON.");
  }
  if (parsed.ok !== true || parsed.liveReachable !== true) {
    throw new DevEnvironmentConflict(
      `Worker live health probe reported ok=${String(parsed.ok)}, liveReachable=${String(parsed.liveReachable)}.`,
    );
  }
  if (parsed.profile !== expectedProfile) {
    throw new DevEnvironmentConflict(
      `Worker profile mismatch (expected ${expectedProfile}, got ${String(parsed.profile)}).`,
    );
  }
  if (typeof parsed.nodeId !== "string" || !parsed.nodeId) {
    throw new DevEnvironmentConflict("Worker live health probe omitted nodeId.");
  }
  if (typeof parsed.fingerprint !== "string" || !/^[0-9a-f]{64}$/i.test(parsed.fingerprint)) {
    throw new DevEnvironmentConflict("Worker live health probe omitted a valid fingerprint.");
  }
  if (
    parsed.live?.ok !== true ||
    parsed.live?.nodeId !== parsed.nodeId ||
    parsed.live?.fingerprint !== parsed.fingerprint ||
    parsed.live?.profile !== expectedProfile
  ) {
    throw new DevEnvironmentConflict(
      "Node live endpoint identity/profile did not match on-disk state.",
    );
  }
  return parsed;
}

function isSupervisorProgramRunning(statusOut: string, program: string): boolean {
  const escaped = program.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}\\s+RUNNING\\b`, "m").test(statusOut);
}

async function verifySupervisedWorkerLive(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  supervision: ContainerSupervision;
  workerBin: string;
  expectedProfile: "full-user" | "scoped-user";
  retries: number;
  retryDelayMs: number;
}): Promise<LiveWorkerDoctorReport> {
  let lastError = "Node did not become reachable.";
  for (let attempt = 0; attempt < input.retries; attempt += 1) {
    try {
      const supStatus = await input.run(input.target, [
        "exec",
        input.target.containerId,
        "supervisorctl",
        "-c",
        input.supervision.supervisorConf,
        "status",
        "vorteo-worker",
      ]);
      if (!isSupervisorProgramRunning(supStatus, "vorteo-worker")) {
        throw new DevEnvironmentConflict(
          `Supervised vorteo-worker is not RUNNING (${supStatus.trim() || "unknown state"}).`,
        );
      }

      const doctorArgs = [
        "exec",
        ...(input.supervision.workerUser !== "root" ? ["-u", input.supervision.workerUser] : []),
        input.target.containerId,
        input.workerBin,
        "doctor",
        "--live",
        "--state",
        input.supervision.workerStateDir,
        "--expect-profile",
        input.expectedProfile,
      ];
      const doctorOut = await input.run(input.target, doctorArgs);
      const report = parseLiveWorkerDoctorOutput(doctorOut, input.expectedProfile);

      const postStatus = await input.run(input.target, [
        "exec",
        input.target.containerId,
        "supervisorctl",
        "-c",
        input.supervision.supervisorConf,
        "status",
        "vorteo-worker",
      ]);
      if (!isSupervisorProgramRunning(postStatus, "vorteo-worker")) {
        throw new DevEnvironmentConflict(
          `Supervised vorteo-worker exited after health probe (${postStatus.trim() || "unknown state"}).`,
        );
      }
      return report;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt + 1 < input.retries && input.retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, input.retryDelayMs));
      }
    }
  }
  throw new DevEnvironmentConflict(lastError);
}

/**
 * Stops the legacy Dev service in a container the Host just started, waiting for supervisord to
 * answer first. Fails closed unless supervisord reports the service is no longer running, so a
 * Host-started container never keeps a legacy daemon that can take work.
 */
async function stopLegacyServiceAfterHostStart(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  supervisorConf: string;
  waitMs: number;
}): Promise<void> {
  const ctl = (...args: string[]) =>
    input.run(input.target, [
      "exec",
      input.target.containerId,
      "supervisorctl",
      "-c",
      input.supervisorConf,
      ...args,
    ]);
  const deadline = Date.now() + input.waitMs;
  for (;;) {
    // `stop` fails while supervisord is still starting and when the service is already stopped;
    // `status` afterwards tells the two apart.
    await ctl("stop", "paseo").catch(() => "");
    // A block left by an earlier attempt starts the worker with the container: keep it down too.
    await ctl("stop", "vorteo-worker").catch(() => "");
    // `supervisorctl status` exits 3 for a program that is not running, and a failed command
    // loses its output, so the status is read through a shell that always exits 0.
    const status = await input
      .run(input.target, [
        "exec",
        input.target.containerId,
        "sh",
        "-c",
        'supervisorctl -c "$1" status paseo || true',
        "sh",
        input.supervisorConf,
      ])
      .catch(() => undefined);
    if (status !== undefined && /^paseo\s+(STOPPED|EXITED|FATAL)\b/m.test(status)) {
      // Supervisor is answering now, so removing a leftover worker block takes effect; done
      // earlier, its reread and update could fail silently against a supervisor still starting.
      await removeSupervisedWorker(input);
      return;
    }
    if (Date.now() >= deadline)
      throw new DevEnvironmentConflict(
        "The legacy Dev service could not be confirmed stopped after starting the container. Conversion was not attempted; retry.",
      );
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** Stops the legacy service under whichever known supervisor config exists; never fails. */
export const EARLY_LEGACY_STOP_SCRIPT =
  'for c in /etc/personal-tailscale/supervisord.conf /etc/supervisor/supervisord.conf; do [ -f "$c" ] && supervisorctl -c "$c" stop paseo; done; true';

export async function convertLegacyDevToNode(input: {
  config?: InstallationConfig;
  stateDir: string;
  target: DevContainerTarget;
  profile: "full-user" | "scoped-user";
  run: DevDockerCommand;
  workerPayloadDir?: string;
  onRecoveryImage?: (digest: string) => Promise<void>;
  liveRetryCount?: number;
  liveRetryDelayMs?: number;
  /**
   * Runs once the legacy service is confirmed stopped, before anything is installed, so the
   * caller can verify that nothing changed since the data was migrated.
   */
  afterLegacyServiceStopped?: () => Promise<void>;
  supervisorWaitMs?: number;
}): Promise<{
  recoveryImageId: string;
  nodeInstalledInContainer: boolean;
  workerHealthVerified: boolean;
  nodeBootstrapCommand: string;
  workerNodeId: string;
  workerFingerprint: string;
}> {
  const pinnedVersion = await resolveHostPinnedVersion(input.config);
  const nodeBootstrapCommand = buildContainerNodeBootstrapCommand(input.profile, pinnedVersion);

  // 1. Container MUST be online and identifiable before touching legacy service. The lifecycle
  // starts a stopped container for the conversion and refuses one that was already running.
  if (!(await devContainerRunning(input.target, input.run))) {
    throw new DevEnvironmentConflict(
      "Start the registered Dev container in Docker before converting it to a Node.",
    );
  }

  // The legacy daemon rewrites its own records about two seconds after the container starts.
  // Ask it to stop in the very first call, before any detection, at both places a supervisor
  // config can be. This call is best effort; the confirmed, fail-closed stop follows below.
  await input
    .run(input.target, ["exec", input.target.containerId, "sh", "-c", EARLY_LEGACY_STOP_SCRIPT])
    .catch(() => "");

  // 2. Verify container architecture and supervisord setup BEFORE mutating anything.
  const unameOut = await input.run(input.target, [
    "exec",
    input.target.containerId,
    "uname",
    "-sm",
  ]);
  const { targetOs, targetArch } = parseContainerPlatform(unameOut);
  const supervision = await detectContainerSupervision(input.target, input.run);

  // The Host started this container for the conversion, so its legacy service comes down before
  // anything else and stays down: conversion has one path, and it never runs beside a live Dev.
  await stopLegacyServiceAfterHostStart({
    target: input.target,
    run: input.run,
    supervisorConf: supervision.supervisorConf,
    waitMs: input.supervisorWaitMs ?? 20_000,
  });
  await input.afterLegacyServiceStopped?.();

  // 3. Stage & install the version-pinned, SHA-256-verified worker payload inside the container.
  const payload = await resolvePinnedWorkerPayload({
    config: input.config,
    stateDir: input.stateDir,
    targetOs,
    targetArch,
    pinnedVersion,
    workerPayloadDir: input.workerPayloadDir,
  });
  const workerBin = await installPinnedWorkerInContainer({
    target: input.target,
    run: input.run,
    payload,
    profile: input.profile,
    supervision,
  });

  // 4. Capture durable Docker recovery image BEFORE modifying supervisord or stopping legacy paseo.
  const recoveryImageId = await preserveDevLayer(input.target, input.run);
  if (input.onRecoveryImage) {
    await input.onRecoveryImage(recoveryImageId);
  }

  // 5. Register the supervised [program:vorteo-worker] (its autostart starts it on `update`),
  // start it and verify it serves. On failure its block is removed again; the caller stops the
  // container, which is the state it was in before the conversion.
  let doctorReport: LiveWorkerDoctorReport;
  try {
    await configureSupervisedWorker({
      target: input.target,
      run: input.run,
      supervision,
      workerBin,
    });
    await input
      .run(input.target, [
        "exec",
        input.target.containerId,
        "supervisorctl",
        "-c",
        supervision.supervisorConf,
        "start",
        "vorteo-worker",
      ])
      .catch(() => "");
    doctorReport = await verifySupervisedWorkerLive({
      target: input.target,
      run: input.run,
      supervision,
      workerBin,
      expectedProfile: input.profile,
      retries: input.liveRetryCount ?? 8,
      retryDelayMs: input.liveRetryDelayMs ?? 400,
    });
  } catch (err) {
    const failureReason = err instanceof Error ? err.message : String(err);
    await removeSupervisedWorker({
      target: input.target,
      run: input.run,
      supervisorConf: supervision.supervisorConf,
    });
    throw new DevEnvironmentConflict(
      `Node live verification failed (${failureReason}). The Node daemon was removed from the container again; recovery image ${recoveryImageId} is preserved. Retry conversion once resolved.`,
    );
  }

  return {
    recoveryImageId,
    nodeInstalledInContainer: true,
    workerHealthVerified: true,
    nodeBootstrapCommand,
    workerNodeId: doctorReport.nodeId,
    workerFingerprint: doctorReport.fingerprint,
  };
}
