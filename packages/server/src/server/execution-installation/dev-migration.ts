import type { DevMigrationInventory, DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { StoredScheduleSchema } from "@getpaseo/protocol/schedule/types";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  chmod,
  copyFile,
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
import { parseStoredAgentRecord } from "../agent/agent-storage.js";
import type { InstallationConfig } from "./config.js";
import {
  devContainerRunning,
  preserveDevLayer,
  readRegularFileTrimmed,
  resolveDockerHostPath,
  type DevDockerCommand,
} from "./dev-environment-docker.js";
import { DevEnvironmentConflict, type DevContainerTarget } from "./dev-environment-state.js";
import {
  DEV_REGISTRY_IMPORT_FILENAME,
  type DevRegistryImportPayload,
} from "../migrations/dev-registry-import.migration.js";
import {
  loadDevAccountMapping,
  managedAccountFamilyForProviderId,
  type DevAccountMapping,
  type ManagedAccountFamily,
} from "./dev-migration-accounts.js";
import {
  closeDirFdSessions,
  DirFdHelperFatalError,
  openDirFdSession,
  type DirFdSession,
  type DirFdSessionOptions,
} from "./dev-migration-dirfd.js";
import {
  createStagedRegistryImportState,
  isContainerLocalPath,
  isWithinProjectsRoot,
  MERGEABLE_PROJECT_REGISTRIES,
  planProjectRegistryMigration,
  type StagedRegistryImportState,
} from "./dev-migration-registries.js";
import {
  isValidManifestEntry,
  manifestEntryKey,
  readOptionalPriorReceipt,
  verifyMigrationReceiptAndBackup as verifyReceiptAndBackupImpl,
  type DevMigrationManifestEntry,
  type StoredDevMigrationReceipt,
} from "./dev-migration-verify.js";

export type { DevMigrationManifestEntry } from "./dev-migration-verify.js";

const execFileAsync = promisify(execFile);

export interface DevMigrationSource {
  kind: "bind-mount" | "docker-cp" | "unavailable";
  unavailableReason?: "container-absent" | "no-bind-mount";
  devHome?: string;
  devPaseoHome?: string;
}

/**
 * Inert conversation and session state buckets only.
 * Explicitly excludes executable/config/credential directories (e.g. skill-library, .agents,
 * broad .pi extensions/settings, local-credential, daemon-keypair.json, node-identity).
 */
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

const PASEO_MIGRATE_DIRS = [
  "agents",
  "agent-journals",
  "agent-requests",
  "agent-switch-history",
  "uploads",
  "creations",
  "projects",
  "schedules",
  "message-queues",
  "message-queue-attachments",
] as const;

const PROVIDER_TRANSCRIPT_DIRS = [
  path.join(".claude", "projects"),
  path.join(".codex", "sessions"),
  path.join(".pi", "agent", "sessions"),
] as const;

const MANAGED_ACCOUNT_TRANSCRIPT_ROOTS: ReadonlyArray<{
  family: ManagedAccountFamily;
  accountsDir: string;
  transcriptSubdir: string;
}> = [
  { family: "claude", accountsDir: "claude-accounts", transcriptSubdir: "projects" },
  { family: "codex", accountsDir: "codex-accounts", transcriptSubdir: "sessions" },
];

const CONTAINER_CWD_PREFIXES = ["/workspace", "/home/paseo/projects", "/home/paseo"] as const;
const MAX_REPORTED_PATHS = 50;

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

function recordCapped(list: string[], value: string): void {
  if (list.length < MAX_REPORTED_PATHS) list.push(value);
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
    recordCapped(out.unreadablePaths, relPrefix || ".");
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
    recordCapped(out.unreadablePaths, relPrefix || ".");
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
      recordCapped(out.unreadablePaths, relPath);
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
      for (const p of nested.unreadablePaths) recordCapped(out.unreadablePaths, p);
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
  overrideRoot?: string,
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
    const st = await lstat(candidate);
    if (st.isSymbolicLink() || !st.isDirectory()) return undefined;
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

export async function resolveDevMigrationSourceFromContainer(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  expectedServerId?: string;
}): Promise<DevMigrationSource> {
  const mounts = await inspectContainerMounts(input.target, input.run);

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
  bucket: (typeof PASEO_MIGRATE_DIRS)[number],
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
      inv.uploads += count;
      break;
    case "creations":
      inv.creations += count;
      break;
    case "projects":
      inv.projects += count;
      break;
    case "schedules":
      inv.schedules += count;
      break;
    default:
      break;
  }
}

function filterForPaseoBucket(bucket: (typeof PASEO_MIGRATE_DIRS)[number]) {
  if (bucket === "projects") {
    return (rel: string) => MERGEABLE_PROJECT_REGISTRIES.has(rel);
  }
  return PASEO_JSON_BUCKETS.has(bucket) ? (rel: string) => rel.endsWith(".json") : () => true;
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
        recordCapped(out.unreadablePaths, `${root.accountsDir}/${entry.name}`);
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
      for (const p of walk.unreadablePaths) recordCapped(out.unreadablePaths, p);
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
  for (const p of walk.unreadablePaths) recordCapped(input.unreadablePaths, p);
  for (const file of walk.files) {
    let st;
    try {
      st = await input.devPaseoSession.statHash(file.relPath);
    } catch (err) {
      if (err instanceof DirFdHelperFatalError) throw err;
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      recordCapped(input.unreadablePaths, file.relPath);
      continue;
    }
    if (!st.exists || !st.regular || !st.sha256) {
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      recordCapped(input.unreadablePaths, file.relPath);
      continue;
    }
    input.inv.providerFiles += 1;
    input.inv.totalBytes += st.size ?? 0;
    input.digestEntries.push(`paseo:${file.relPath}:${st.sha256}`);
  }
}

async function inspectProviderTranscripts(input: {
  devHome: string;
  devHomeSession: DirFdSession;
  inv: DevMigrationInventory;
  digestEntries: string[];
  unreadablePaths: string[];
}): Promise<void> {
  for (const rel of PROVIDER_TRANSCRIPT_DIRS) {
    const normalizedRel = rel.split(path.sep).join("/");
    const walk = await walkInertFilesNoFollow(
      path.join(input.devHome, rel),
      normalizedRel,
      (fileRel) => fileRel.endsWith(".jsonl"),
    );
    input.inv.symlinksSkipped += walk.symlinksSkipped;
    input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + walk.unreadableEntries;
    input.inv.nonInertSkipped = (input.inv.nonInertSkipped ?? 0) + walk.nonInertSkipped;
    for (const p of walk.unreadablePaths) recordCapped(input.unreadablePaths, p);
    for (const file of walk.files) {
      let st;
      try {
        st = await input.devHomeSession.statHash(file.relPath);
      } catch (err) {
        if (err instanceof DirFdHelperFatalError) throw err;
        input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
        recordCapped(input.unreadablePaths, file.relPath);
        continue;
      }
      if (!st.exists || !st.regular || !st.sha256) {
        input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
        recordCapped(input.unreadablePaths, file.relPath);
        continue;
      }
      input.inv.providerFiles += 1;
      input.inv.totalBytes += st.size ?? 0;
      input.digestEntries.push(`provider:${file.relPath}:${st.sha256}`);
    }
  }
}

async function inspectPaseoBucket(input: {
  devPaseoHome: string;
  hostPaseoHome: string;
  devPaseoSession: DirFdSession;
  dir: (typeof PASEO_MIGRATE_DIRS)[number];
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
  for (const p of walk.unreadablePaths) recordCapped(input.unreadablePaths, p);

  let readableCount = 0;
  for (const file of walk.files) {
    let st;
    try {
      st = await input.devPaseoSession.statHash(file.relPath);
    } catch (err) {
      if (err instanceof DirFdHelperFatalError) throw err;
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      recordCapped(input.unreadablePaths, file.relPath);
      continue;
    }
    if (!st.exists || !st.regular || !st.sha256) {
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      recordCapped(input.unreadablePaths, file.relPath);
      continue;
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
  source: DevMigrationSource;
  hostPaseoHome: string;
  dirFdOptions?: Pick<DirFdSessionOptions, "timeoutMs" | "helperScriptOverride">;
}): Promise<DevMigrationInventory> {
  const inv = emptyInventory(input.source.kind, input.source.unavailableReason);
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
      devPaseoHome: input.source.devPaseoHome,
      devPaseoSession,
      inv,
      digestEntries,
      unreadablePaths,
    });

    if (input.source.devHome && devHomeSession) {
      await inspectProviderTranscripts({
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

  digestEntries.sort();
  inv.unreadablePaths = unreadablePaths;
  inv.sourceDigest = createHash("sha256")
    .update(JSON.stringify({ entries: digestEntries, unreadable: unreadablePaths }))
    .digest("hex");
  return inv;
}

export function remapContainerCwd(
  cwd: string,
  resolvedHostProjectsRoot?: string,
): { cwd: string; remapped: boolean } {
  if (!resolvedHostProjectsRoot || !cwd.startsWith("/") || cwd.includes("\0")) {
    return { cwd, remapped: false };
  }
  const normalizedContainer = path.posix.normalize(cwd);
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

function remapPersistenceForHost(input: {
  persistence: ReturnType<typeof parseStoredAgentRecord>["persistence"];
  mappedProvider?: string;
  projectsRoot?: string;
}) {
  if (!input.persistence) return input.persistence;
  let next = input.persistence;
  if (input.mappedProvider && next.provider !== input.mappedProvider) {
    next = { ...next, provider: input.mappedProvider };
  }
  if (next.metadata && typeof next.metadata.cwd === "string") {
    const mapped = remapContainerCwd(next.metadata.cwd, input.projectsRoot);
    if (mapped.remapped) {
      next = { ...next, metadata: { ...next.metadata, cwd: mapped.cwd } };
    }
  }
  return next;
}

function transformMigratedAgentJson(input: {
  raw: Buffer;
  projectsRoot?: string;
  accountMap: DevAccountMapping;
}):
  | {
      ok: true;
      agentId: string;
      bytes: Buffer;
      remapped: boolean;
      unremappedContainerPath: boolean;
    }
  | { ok: false; reason: string } {
  let record: ReturnType<typeof parseStoredAgentRecord>;
  try {
    record = parseStoredAgentRecord(JSON.parse(input.raw.toString("utf8")) as unknown);
  } catch {
    return { ok: false, reason: "invalid Dev agent JSON" };
  }
  let nextProvider = record.provider;
  const managedFamily = managedAccountFamilyForProviderId(record.provider);
  if (managedFamily) {
    const mapped = input.accountMap.resolveManagedAccount(managedFamily, record.provider);
    if (mapped) {
      nextProvider = mapped;
    } else if (!input.accountMap.hasHostManagedAccount(managedFamily, record.provider)) {
      return {
        ok: false,
        reason: `Dev account "${record.provider}" is not configured on this Host`,
      };
    }
  }

  const { cwd: nextCwd, remapped } = remapContainerCwd(record.cwd, input.projectsRoot);
  const unremappedContainerPath = !remapped && isContainerLocalPath(record.cwd);
  const nextLabels: Record<string, string> = {
    ...record.labels,
    "vorteo.migrated-from": "legacy-dev-container",
    ...(remapped ? { "vorteo.legacy-cwd": record.cwd } : {}),
  };
  const nextPersistence = remapPersistenceForHost({
    persistence: record.persistence,
    mappedProvider: nextProvider !== record.provider ? nextProvider : undefined,
    projectsRoot: input.projectsRoot,
  });
  const updated = {
    ...record,
    provider: nextProvider,
    cwd: nextCwd,
    labels: nextLabels,
    ...(nextPersistence !== undefined ? { persistence: nextPersistence } : {}),
  };
  return {
    ok: true,
    agentId: record.id,
    bytes: Buffer.from(`${JSON.stringify(updated, null, 2)}\n`, "utf8"),
    remapped,
    unremappedContainerPath,
  };
}

function transformMigratedScheduleJson(input: {
  raw: Buffer;
  projectsRoot?: string;
  migratedAt: string;
}):
  | {
      ok: true;
      scheduleId: string;
      scheduleLabel: string;
      wasPausedByMigration: boolean;
      bytes: Buffer;
      remapped: boolean;
    }
  | { ok: false; reason: string } {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(input.raw.toString("utf8"));
  } catch {
    return { ok: false, reason: "invalid Dev JSON" };
  }
  const parsed = StoredScheduleSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { ok: false, reason: "invalid Dev schedule record" };
  }
  const schedule = parsed.data;
  let nextTarget = schedule.target;
  let remapped = false;
  if (schedule.target.type === "new-agent") {
    const rawCwd = schedule.target.config.cwd;
    const mapped = remapContainerCwd(rawCwd, input.projectsRoot);
    if (mapped.remapped) {
      remapped = true;
      nextTarget = {
        ...schedule.target,
        config: { ...schedule.target.config, cwd: mapped.cwd },
      };
    } else if (
      !isContainerLocalPath(rawCwd) &&
      !isWithinProjectsRoot(rawCwd, input.projectsRoot) &&
      rawCwd.startsWith("/")
    ) {
      return { ok: false, reason: `non-container absolute schedule cwd (${rawCwd})` };
    }
  }
  const wasPausedByMigration = schedule.status === "active";
  const updated = {
    ...schedule,
    target: nextTarget,
    ...(wasPausedByMigration
      ? {
          status: "paused" as const,
          pausedAt: schedule.pausedAt ?? input.migratedAt,
          nextRunAt: null,
        }
      : {}),
  };
  return {
    ok: true,
    scheduleId: schedule.id,
    scheduleLabel: schedule.name?.trim() || schedule.id,
    wasPausedByMigration,
    bytes: Buffer.from(`${JSON.stringify(updated, null, 2)}\n`, "utf8"),
    remapped,
  };
}

async function scanHostAgentIds(
  hostPaseoHome: string,
  hostSession: DirFdSession,
): Promise<{ allIds: Set<string>; migratedIds: Set<string> }> {
  const allIds = new Set<string>();
  const migratedIds = new Set<string>();
  const walk = await walkInertFilesNoFollow(path.join(hostPaseoHome, "agents"), "agents", (rel) =>
    rel.endsWith(".json"),
  );
  for (const file of walk.files) {
    let raw: Buffer;
    try {
      raw = await hostSession.read(file.relPath);
    } catch (err) {
      if (err instanceof DirFdHelperFatalError) throw err;
      continue;
    }
    try {
      const record = parseStoredAgentRecord(JSON.parse(raw.toString("utf8")) as unknown);
      allIds.add(record.id);
      if (record.labels["vorteo.migrated-from"] === "legacy-dev-container") {
        migratedIds.add(record.id);
      }
    } catch {
      // Ignore corrupt or non-agent JSON files while indexing valid Host agents
    }
  }
  return { allIds, migratedIds };
}

function recordBucketMigration(
  result: DevMigrationResult,
  bucket: (typeof PASEO_MIGRATE_DIRS)[number],
): void {
  switch (bucket) {
    case "agent-journals":
      result.journalsMigrated += 1;
      break;
    case "uploads":
      result.uploadsMigrated += 1;
      break;
    case "creations":
      result.creationsMigrated += 1;
      break;
    case "schedules":
      result.schedulesMigrated += 1;
      break;
    default:
      break;
  }
}

function matchesExclusion(excludeSet: ReadonlySet<string>, relPath: string, detail?: string) {
  return excludeSet.has(relPath) || (detail ? excludeSet.has(detail) : false);
}

interface ThreeWayWriteOutcome {
  kind: "copied" | "updated" | "identical" | "both-changed" | "conflict";
  manifestHostSha256: string;
  manifestHostByteLength?: number;
}

async function applyThreeWayHostWrite(input: {
  prior?: DevMigrationManifestEntry;
  sourceSha256: string;
  destRelPath: string;
  hostSession: DirFdSession;
  newHostSha256: string;
  newHostByteLength?: number;
  writeToHost: (options?: {
    replaceIfSha256?: string;
  }) => Promise<"copied" | "identical" | "conflict">;
}): Promise<ThreeWayWriteOutcome> {
  const { prior } = input;
  if (prior) {
    // 1. Dev unchanged since last migration -> Host is authoritative (keeps edits, moves & deletions)
    if (prior.sourceSha256 === input.sourceSha256) {
      return {
        kind: "identical",
        manifestHostSha256: prior.hostSha256,
        manifestHostByteLength: prior.hostByteLength,
      };
    }
    // 2. Dev changed -> check if Host copy is still byte-equal to what we wrote previously
    const hostStat = await input.hostSession.statHash(input.destRelPath);
    if (hostStat.exists && hostStat.regular && hostStat.sha256 === prior.hostSha256) {
      const outcome = await input.writeToHost({ replaceIfSha256: prior.hostSha256 });
      if (outcome === "copied" || outcome === "identical") {
        return {
          kind: "updated",
          manifestHostSha256: input.newHostSha256,
          manifestHostByteLength: input.newHostByteLength,
        };
      }
    }
    // 3. Both Dev and Host changed (or Host moved/deleted) -> keep Host, keep newer Dev in backup
    return {
      kind: "both-changed",
      manifestHostSha256: prior.hostSha256,
      manifestHostByteLength: prior.hostByteLength,
    };
  }
  const outcome = await input.writeToHost();
  return {
    kind: outcome,
    manifestHostSha256: input.newHostSha256,
    manifestHostByteLength: input.newHostByteLength,
  };
}

async function stageProjectRegistryFile(input: {
  relPath: string;
  rawBytes: Buffer;
  sourceSha256: string;
  hostSession: DirFdSession;
  backupHostPreMergeSession: DirFdSession;
  projectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  excludeSet: ReadonlySet<string>;
  excludedPaths: string[];
  conflictPaths: string[];
  manifest: DevMigrationManifestEntry[];
}): Promise<void> {
  let existingHostBytes: Buffer | undefined;
  try {
    existingHostBytes = await input.hostSession.read(input.relPath);
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    existingHostBytes = undefined;
  }
  if (existingHostBytes) {
    await input.backupHostPreMergeSession.write(input.relPath, existingHostBytes);
  }

  const recordConflict = (detail: string) => {
    input.result.conflictsCount = (input.result.conflictsCount ?? 0) + 1;
    recordCapped(input.conflictPaths, detail);
  };
  const recordExcluded = (detail: string) => {
    input.result.excludedCount = (input.result.excludedCount ?? 0) + 1;
    recordCapped(input.excludedPaths, detail);
  };
  const planned = planProjectRegistryMigration({
    relPath: input.relPath,
    devRawBytes: input.rawBytes,
    hostRawBytes: existingHostBytes,
    projectsRoot: input.projectsRoot,
    devServerId: input.devServerId,
    hostServerId: input.hostServerId,
    remapPath: remapContainerCwd,
    staged: input.staged,
    result: input.result,
    excludeSet: input.excludeSet,
    recordExcluded,
    recordConflict,
  });

  if (planned.hadConflicts) {
    input.result.filesSkipped += 1;
    return;
  }
  if (planned.added > 0) {
    if (input.relPath === "projects/projects.json") {
      input.result.projectsMigrated += planned.added;
    } else if (input.relPath === "projects/workspaces.json") {
      input.result.workspacesMigrated = (input.result.workspacesMigrated ?? 0) + planned.added;
    } else if (input.relPath === "projects/workspace-labels.json") {
      input.result.labelsMigrated = (input.result.labelsMigrated ?? 0) + planned.added;
    }
  } else {
    input.result.filesSkipped += 1;
  }
  input.manifest.push({
    scope: "paseo",
    relPath: input.relPath,
    sourceSha256: input.sourceSha256,
    hostSha256: existingHostBytes ? sha256Buffer(existingHostBytes) : input.sourceSha256,
    backupSubdir: "paseo",
    verification: "registry-import",
  });
}

function recordPaseoOutcome(input: {
  dir: (typeof PASEO_MIGRATE_DIRS)[number];
  relPath: string;
  isAgentJson: boolean;
  agentId?: string;
  scheduleId?: string;
  scheduleLabel?: string;
  wasPausedByMigration?: boolean;
  sourceSha256: string;
  bytesWritten: number;
  remappedCount: number;
  outcome: ThreeWayWriteOutcome;
  result: DevMigrationResult;
  excludeSet: ReadonlySet<string>;
  excludedPaths: string[];
  excludedFilePaths: string[];
  bothChangedPaths: string[];
  pausedScheduleNames: string[];
  conflictPaths: string[];
  manifest: DevMigrationManifestEntry[];
}): void {
  const entryMeta = {
    ...(input.agentId ? { agentId: input.agentId } : {}),
    ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}),
  };
  if (input.outcome.kind === "copied" || input.outcome.kind === "updated") {
    input.result.filesCopied += 1;
    input.result.bytesCopied += input.bytesWritten;
    input.result.cwdRemapped += input.remappedCount;
    if (input.outcome.kind === "updated") {
      input.result.updatedOnRerunCount = (input.result.updatedOnRerunCount ?? 0) + 1;
    }
    if (input.isAgentJson) {
      input.result.conversationsMigrated += 1;
    } else {
      recordBucketMigration(input.result, input.dir);
    }
    if (input.wasPausedByMigration && input.scheduleLabel) {
      input.result.schedulesPaused = (input.result.schedulesPaused ?? 0) + 1;
      recordCapped(input.pausedScheduleNames, input.scheduleLabel);
    }
    input.manifest.push({
      scope: "paseo",
      relPath: input.relPath,
      sourceSha256: input.sourceSha256,
      hostSha256: input.outcome.manifestHostSha256,
      backupSubdir: "paseo",
      ...entryMeta,
    });
    return;
  }
  if (input.outcome.kind === "identical") {
    input.result.filesSkipped += 1;
    if (input.isAgentJson) input.result.conversationsSkipped += 1;
    input.manifest.push({
      scope: "paseo",
      relPath: input.relPath,
      sourceSha256: input.sourceSha256,
      hostSha256: input.outcome.manifestHostSha256,
      backupSubdir: "paseo",
      ...entryMeta,
    });
    return;
  }
  if (input.outcome.kind === "both-changed") {
    input.result.filesSkipped += 1;
    if (input.isAgentJson) input.result.conversationsSkipped += 1;
    input.result.bothChangedKeptHostCount = (input.result.bothChangedKeptHostCount ?? 0) + 1;
    recordCapped(input.bothChangedPaths, input.relPath);
    input.manifest.push({
      scope: "paseo",
      relPath: input.relPath,
      sourceSha256: input.sourceSha256,
      hostSha256: input.outcome.manifestHostSha256,
      backupSubdir: "paseo",
      bothChangedKeptHost: true,
      ...entryMeta,
    });
    return;
  }
  input.result.filesSkipped += 1;
  if (input.isAgentJson) input.result.conversationsSkipped += 1;
  if (matchesExclusion(input.excludeSet, input.relPath)) {
    input.result.excludedCount = (input.result.excludedCount ?? 0) + 1;
    recordCapped(input.excludedPaths, input.relPath);
    input.excludedFilePaths.push(input.relPath);
    return;
  }
  input.result.conflictsCount = (input.result.conflictsCount ?? 0) + 1;
  recordCapped(input.conflictPaths, input.relPath);
}

function recordConflictOrExcludeFile(input: {
  relPath: string;
  detail: string;
  isAgentJson: boolean;
  result: DevMigrationResult;
  excludeSet: ReadonlySet<string>;
  excludedPaths: string[];
  excludedFilePaths: string[];
  conflictPaths: string[];
}): void {
  input.result.filesSkipped += 1;
  if (input.isAgentJson) input.result.conversationsSkipped += 1;
  if (matchesExclusion(input.excludeSet, input.relPath, input.detail)) {
    input.result.excludedCount = (input.result.excludedCount ?? 0) + 1;
    recordCapped(input.excludedPaths, input.detail);
    input.excludedFilePaths.push(input.relPath);
    return;
  }
  input.result.conflictsCount = (input.result.conflictsCount ?? 0) + 1;
  recordCapped(input.conflictPaths, input.detail);
}

interface PreparedPaseoPayload {
  payload: Buffer;
  remappedCount: number;
  agentId?: string;
  scheduleId?: string;
  scheduleLabel?: string;
  wasPausedByMigration?: boolean;
}

function preparePaseoPayload(input: {
  dir: (typeof PASEO_MIGRATE_DIRS)[number];
  relPath: string;
  rawBytes: Buffer;
  projectsRoot?: string;
  migratedAt: string;
  accountMap: DevAccountMapping;
  result: DevMigrationResult;
}): { ok: true; data: PreparedPaseoPayload } | { ok: false; detail: string } {
  if (input.dir === "agents" && input.relPath.endsWith(".json")) {
    const transformed = transformMigratedAgentJson({
      raw: input.rawBytes,
      projectsRoot: input.projectsRoot,
      accountMap: input.accountMap,
    });
    if (!transformed.ok) {
      return { ok: false, detail: `${input.relPath}: ${transformed.reason}` };
    }
    if (transformed.unremappedContainerPath) {
      input.result.unremappedPathsCount = (input.result.unremappedPathsCount ?? 0) + 1;
    }
    return {
      ok: true,
      data: {
        payload: transformed.bytes,
        remappedCount: transformed.remapped ? 1 : 0,
        agentId: transformed.agentId,
      },
    };
  }
  if (input.dir === "schedules" && input.relPath.endsWith(".json")) {
    const sched = transformMigratedScheduleJson({
      raw: input.rawBytes,
      projectsRoot: input.projectsRoot,
      migratedAt: input.migratedAt,
    });
    if (!sched.ok) {
      return { ok: false, detail: `${input.relPath}: ${sched.reason}` };
    }
    return {
      ok: true,
      data: {
        payload: sched.bytes,
        remappedCount: sched.remapped ? 1 : 0,
        scheduleId: sched.scheduleId,
        scheduleLabel: sched.scheduleLabel,
        wasPausedByMigration: sched.wasPausedByMigration,
      },
    };
  }
  if (PASEO_JSON_BUCKETS.has(input.dir)) {
    try {
      JSON.parse(input.rawBytes.toString("utf8"));
      return { ok: true, data: { payload: input.rawBytes, remappedCount: 0 } };
    } catch {
      return { ok: false, detail: `${input.relPath}: invalid Dev JSON` };
    }
  }
  return { ok: true, data: { payload: input.rawBytes, remappedCount: 0 } };
}

interface MigrationRunState {
  projectsRoot?: string;
  migratedAt: string;
  devServerId?: string;
  hostServerId?: string;
  accountMap: DevAccountMapping;
  hostAgents: { allIds: Set<string>; migratedIds: Set<string> };
  priorByKey: ReadonlyMap<string, DevMigrationManifestEntry>;
  excludeSet: ReadonlySet<string>;
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  conflictPaths: string[];
  unreadablePaths: string[];
  excludedPaths: string[];
  excludedFilePaths: string[];
  bothChangedPaths: string[];
  pausedScheduleNames: string[];
  unmappedAccountIds: Set<string>;
  manifest: DevMigrationManifestEntry[];
  digestEntries: string[];
}

function recordUnreadableOrExclude(state: MigrationRunState, relPath: string): void {
  if (matchesExclusion(state.excludeSet, relPath)) {
    state.result.excludedCount = (state.result.excludedCount ?? 0) + 1;
    recordCapped(state.excludedPaths, `${relPath}: unreadable entry left out`);
    state.excludedFilePaths.push(relPath);
    return;
  }
  state.result.unreadableEntries = (state.result.unreadableEntries ?? 0) + 1;
  recordCapped(state.unreadablePaths, relPath);
}

async function migratePaseoBucket(input: {
  devPaseoHome: string;
  devSession: DirFdSession;
  hostSession: DirFdSession;
  backupSession: DirFdSession;
  backupHostPreMergeSession: DirFdSession;
  dir: (typeof PASEO_MIGRATE_DIRS)[number];
  state: MigrationRunState;
}): Promise<void> {
  const { state } = input;
  const walk = await walkInertFilesNoFollow(
    path.join(input.devPaseoHome, input.dir),
    input.dir,
    filterForPaseoBucket(input.dir),
  );
  if (input.dir === "projects") {
    const rank = (rel: string) => {
      if (rel === "projects/projects.json") return 0;
      if (rel === "projects/workspaces.json") return 1;
      return 2;
    };
    walk.files.sort((a, b) => rank(a.relPath) - rank(b.relPath));
  }
  state.result.symlinksRejected += walk.symlinksSkipped;
  for (const p of walk.unreadablePaths) recordUnreadableOrExclude(state, p);

  for (const file of walk.files) {
    let rawBytes: Buffer;
    try {
      rawBytes = await input.devSession.read(file.relPath);
    } catch (err) {
      if (err instanceof DirFdHelperFatalError) throw err;
      recordUnreadableOrExclude(state, file.relPath);
      continue;
    }

    const sourceSha256 = sha256Buffer(rawBytes);
    state.digestEntries.push(`paseo:${file.relPath}:${sourceSha256}`);
    await input.backupSession.write(file.relPath, rawBytes);

    if (input.dir === "projects" && MERGEABLE_PROJECT_REGISTRIES.has(file.relPath)) {
      await stageProjectRegistryFile({
        relPath: file.relPath,
        rawBytes,
        sourceSha256,
        hostSession: input.hostSession,
        backupHostPreMergeSession: input.backupHostPreMergeSession,
        projectsRoot: state.projectsRoot,
        devServerId: state.devServerId,
        hostServerId: state.hostServerId,
        staged: state.staged,
        result: state.result,
        excludeSet: state.excludeSet,
        excludedPaths: state.excludedPaths,
        conflictPaths: state.conflictPaths,
        manifest: state.manifest,
      });
      continue;
    }

    const isAgentJson = input.dir === "agents" && file.relPath.endsWith(".json");
    const prepared = preparePaseoPayload({
      dir: input.dir,
      relPath: file.relPath,
      rawBytes,
      projectsRoot: state.projectsRoot,
      migratedAt: state.migratedAt,
      accountMap: state.accountMap,
      result: state.result,
    });
    if (!prepared.ok) {
      recordConflictOrExcludeFile({
        relPath: file.relPath,
        detail: prepared.detail,
        isAgentJson,
        result: state.result,
        excludeSet: state.excludeSet,
        excludedPaths: state.excludedPaths,
        excludedFilePaths: state.excludedFilePaths,
        conflictPaths: state.conflictPaths,
      });
      continue;
    }

    const prior = state.priorByKey.get(manifestEntryKey("paseo", file.relPath));
    const { data } = prepared;
    // S2: Detect first-run agent ID collision even when Host stores it in a different cwd directory.
    if (
      isAgentJson &&
      !prior &&
      data.agentId &&
      state.hostAgents.allIds.has(data.agentId) &&
      !state.hostAgents.migratedIds.has(data.agentId)
    ) {
      recordConflictOrExcludeFile({
        relPath: file.relPath,
        detail: `${file.relPath}: agent id "${data.agentId}" already exists on Host`,
        isAgentJson: true,
        result: state.result,
        excludeSet: state.excludeSet,
        excludedPaths: state.excludedPaths,
        excludedFilePaths: state.excludedFilePaths,
        conflictPaths: state.conflictPaths,
      });
      continue;
    }

    const newHostSha256 = sha256Buffer(data.payload);
    let outcome: ThreeWayWriteOutcome;
    if (isAgentJson && !prior && data.agentId && state.hostAgents.migratedIds.has(data.agentId)) {
      // Agent was already migrated earlier (e.g., moved by AgentStorage without prior receipt).
      outcome = { kind: "identical", manifestHostSha256: newHostSha256 };
    } else {
      outcome = await applyThreeWayHostWrite({
        prior,
        sourceSha256,
        destRelPath: file.relPath,
        hostSession: input.hostSession,
        newHostSha256,
        writeToHost: (opts) => input.hostSession.write(file.relPath, data.payload, opts),
      });
    }

    recordPaseoOutcome({
      dir: input.dir,
      relPath: file.relPath,
      isAgentJson,
      agentId: data.agentId,
      scheduleId: data.scheduleId,
      scheduleLabel: data.scheduleLabel,
      wasPausedByMigration: data.wasPausedByMigration,
      sourceSha256,
      bytesWritten: data.payload.length,
      remappedCount: data.remappedCount,
      outcome,
      result: state.result,
      excludeSet: state.excludeSet,
      excludedPaths: state.excludedPaths,
      excludedFilePaths: state.excludedFilePaths,
      bothChangedPaths: state.bothChangedPaths,
      pausedScheduleNames: state.pausedScheduleNames,
      conflictPaths: state.conflictPaths,
      manifest: state.manifest,
    });
  }
}

async function migrateSingleTranscript(input: {
  scope: "paseo" | "provider";
  backupSubdir: "paseo" | "provider-home";
  srcRelPath: string;
  destRelPath: string;
  srcSession: DirFdSession;
  destSession: DirFdSession;
  backupSession: DirFdSession;
  state: MigrationRunState;
}): Promise<void> {
  const { state } = input;
  let st;
  try {
    st = await input.srcSession.statHash(input.srcRelPath);
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    recordUnreadableOrExclude(state, input.srcRelPath);
    return;
  }
  if (!st.exists || !st.regular || !st.sha256) {
    recordUnreadableOrExclude(state, input.srcRelPath);
    return;
  }
  const sourceSha256 = st.sha256;
  const sourceBytes = st.size ?? 0;
  state.digestEntries.push(`${input.scope}:${input.srcRelPath}:${sourceSha256}`);
  await input.srcSession.streamCopyTo(input.srcRelPath, input.backupSession, input.srcRelPath);

  const prior = state.priorByKey.get(manifestEntryKey(input.scope, input.srcRelPath));
  const outcome = await applyThreeWayHostWrite({
    prior,
    sourceSha256,
    destRelPath: input.destRelPath,
    hostSession: input.destSession,
    newHostSha256: sourceSha256,
    newHostByteLength: sourceBytes,
    writeToHost: async (opts) =>
      (
        await input.srcSession.streamCopyTo(
          input.srcRelPath,
          input.destSession,
          input.destRelPath,
          opts,
        )
      ).outcome,
  });

  const destMeta = input.destRelPath !== input.srcRelPath ? { destRelPath: input.destRelPath } : {};
  if (outcome.kind === "copied" || outcome.kind === "updated") {
    state.result.filesCopied += 1;
    state.result.providerFilesMigrated += 1;
    state.result.bytesCopied += sourceBytes;
    if (outcome.kind === "updated") {
      state.result.updatedOnRerunCount = (state.result.updatedOnRerunCount ?? 0) + 1;
    }
    state.manifest.push({
      scope: input.scope,
      relPath: input.srcRelPath,
      ...destMeta,
      sourceSha256,
      hostSha256: outcome.manifestHostSha256,
      hostByteLength: outcome.manifestHostByteLength,
      backupSubdir: input.backupSubdir,
    });
    return;
  }
  if (outcome.kind === "identical") {
    state.result.filesSkipped += 1;
    state.manifest.push({
      scope: input.scope,
      relPath: input.srcRelPath,
      ...destMeta,
      sourceSha256,
      hostSha256: outcome.manifestHostSha256,
      hostByteLength: outcome.manifestHostByteLength,
      backupSubdir: input.backupSubdir,
    });
    return;
  }
  if (outcome.kind === "both-changed") {
    state.result.filesSkipped += 1;
    state.result.bothChangedKeptHostCount = (state.result.bothChangedKeptHostCount ?? 0) + 1;
    recordCapped(state.bothChangedPaths, input.srcRelPath);
    state.manifest.push({
      scope: input.scope,
      relPath: input.srcRelPath,
      ...destMeta,
      sourceSha256,
      hostSha256: outcome.manifestHostSha256,
      hostByteLength: outcome.manifestHostByteLength,
      backupSubdir: input.backupSubdir,
      bothChangedKeptHost: true,
    });
    return;
  }
  recordConflictOrExcludeFile({
    relPath: input.srcRelPath,
    detail: input.srcRelPath,
    isAgentJson: false,
    result: state.result,
    excludeSet: state.excludeSet,
    excludedPaths: state.excludedPaths,
    excludedFilePaths: state.excludedFilePaths,
    conflictPaths: state.conflictPaths,
  });
}

async function migrateManagedAccountTranscripts(input: {
  devPaseoHome: string;
  devSession: DirFdSession;
  hostSession: DirFdSession;
  backupSession: DirFdSession;
  state: MigrationRunState;
}): Promise<void> {
  const { state } = input;
  const walk = await walkManagedAccountTranscripts(input.devPaseoHome);
  state.result.symlinksRejected += walk.symlinksSkipped;
  for (const p of walk.unreadablePaths) recordUnreadableOrExclude(state, p);

  for (const file of walk.files) {
    const hostAccountId = state.accountMap.resolveManagedAccount(file.family, file.devAccountId);
    if (!hostAccountId) {
      let st;
      try {
        st = await input.devSession.statHash(file.relPath);
      } catch (err) {
        if (err instanceof DirFdHelperFatalError) throw err;
        recordUnreadableOrExclude(state, file.relPath);
        continue;
      }
      if (!st.exists || !st.regular || !st.sha256) {
        recordUnreadableOrExclude(state, file.relPath);
        continue;
      }
      state.digestEntries.push(`paseo:${file.relPath}:${st.sha256}`);
      await input.devSession.streamCopyTo(file.relPath, input.backupSession, file.relPath);
      state.unmappedAccountIds.add(file.devAccountId);
      state.result.filesSkipped += 1;
      state.manifest.push({
        scope: "paseo",
        relPath: file.relPath,
        sourceSha256: st.sha256,
        hostSha256: st.sha256,
        backupSubdir: "paseo",
        verification: "backup-only",
      });
      continue;
    }
    const destRelPath = `${file.accountsDir}/${hostAccountId}/${file.innerRelPath}`;
    await migrateSingleTranscript({
      scope: "paseo",
      backupSubdir: "paseo",
      srcRelPath: file.relPath,
      destRelPath,
      srcSession: input.devSession,
      destSession: input.hostSession,
      backupSession: input.backupSession,
      state,
    });
  }
}

async function migrateProviderTranscripts(input: {
  devHome: string;
  devHomeSession: DirFdSession;
  hostOsSession: DirFdSession;
  backupProviderSession: DirFdSession;
  state: MigrationRunState;
}): Promise<void> {
  const { state } = input;
  for (const relDir of PROVIDER_TRANSCRIPT_DIRS) {
    const normalizedRel = relDir.split(path.sep).join("/");
    const walk = await walkInertFilesNoFollow(
      path.join(input.devHome, relDir),
      normalizedRel,
      (fileRel) => fileRel.endsWith(".jsonl"),
    );
    state.result.symlinksRejected += walk.symlinksSkipped;
    for (const p of walk.unreadablePaths) recordUnreadableOrExclude(state, p);
    for (const file of walk.files) {
      await migrateSingleTranscript({
        scope: "provider",
        backupSubdir: "provider-home",
        srcRelPath: file.relPath,
        destRelPath: file.relPath,
        srcSession: input.devHomeSession,
        destSession: input.hostOsSession,
        backupSession: input.backupProviderSession,
        state,
      });
    }
  }
}

async function writeStagedRegistryImportFile(input: {
  hostSession: DirFdSession;
  staged: StagedRegistryImportState;
  sourceDigest: string;
}): Promise<{ bytesWritten: number; importId: string }> {
  const relPath = `projects/${DEV_REGISTRY_IMPORT_FILENAME}`;
  const importId = randomUUID();
  const payload: DevRegistryImportPayload = {
    version: 1,
    importId,
    sourceDigest: input.sourceDigest,
    projects: input.staged.projects,
    ...(input.staged.projectKeyBackfills.length > 0
      ? { projectKeyBackfills: input.staged.projectKeyBackfills }
      : {}),
    workspaces: input.staged.workspaces,
    labels: input.staged.labels,
  };
  const bytes = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
  const existing = await input.hostSession.statHash(relPath);
  const existingSha = existing.exists && existing.regular ? existing.sha256 : undefined;
  const outcome = await input.hostSession.write(
    relPath,
    bytes,
    existingSha ? { replaceIfSha256: existingSha } : undefined,
  );
  if (outcome === "conflict") {
    throw new DevEnvironmentConflict(
      "Could not write staged Host registry import file; retry data migration.",
    );
  }
  return { bytesWritten: bytes.length, importId };
}

async function loadPriorManifestIndex(
  receiptPath: string,
): Promise<Map<string, DevMigrationManifestEntry>> {
  const priorReceipt = await readOptionalPriorReceipt(receiptPath);
  const priorByKey = new Map<string, DevMigrationManifestEntry>();
  if (Array.isArray(priorReceipt?.manifest)) {
    for (const entry of priorReceipt.manifest) {
      if (isValidManifestEntry(entry)) {
        priorByKey.set(manifestEntryKey(entry.scope, entry.relPath), entry);
      }
    }
  }
  return priorByKey;
}

function createInitialMigrationResult(input: {
  homeTranscriptsUnavailable: boolean;
  conflictPaths: string[];
  unreadablePaths: string[];
  excludedPaths: string[];
  bothChangedPaths: string[];
  pausedScheduleNames: string[];
}): DevMigrationResult {
  return {
    sourceDigest: "",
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
    updatedOnRerunCount: 0,
    bothChangedKeptHostCount: 0,
    bothChangedPaths: input.bothChangedPaths,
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
    workspacesSkippedExisting: 0,
    workspacesDuplicateCwd: 0,
    labelsSkippedExisting: 0,
    systemEntriesSkipped: 0,
    registryImportPending: false,
  };
}

export async function migrateLegacyDevData(input: {
  source: DevMigrationSource;
  hostPaseoHome: string;
  hostOsHome?: string;
  stateDir: string;
  backupBaseDir: string;
  hostProjectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
  excludeConflictPaths?: readonly string[];
  dirFdOptions?: Pick<DirFdSessionOptions, "timeoutMs" | "helperScriptOverride">;
}): Promise<{ result: DevMigrationResult; backupDir: string; receiptPath: string }> {
  if (input.source.kind === "unavailable" || !input.source.devPaseoHome) {
    throw new DevEnvironmentConflict(
      "Legacy Dev data directory could not be located on this Host. Verify Dev mounts before migrating.",
    );
  }

  const migratedAt = new Date().toISOString();
  const timestamp = migratedAt.replace(/[-:.]/g, "");
  const backupDir = path.join(input.backupBaseDir, timestamp);
  await mkdir(backupDir, { recursive: true, mode: 0o700 });

  const receiptPath = path.join(input.stateDir, "dev-migration-receipt.json");
  const priorByKey = await loadPriorManifestIndex(receiptPath);
  const projectsRoot = await resolveProjectsRoot(input.hostPaseoHome, input.hostProjectsRoot);
  const accountMap = await loadDevAccountMapping({
    stateDir: input.stateDir,
    hostPaseoHome: input.hostPaseoHome,
    devServerId: input.devServerId,
    hostServerId: input.hostServerId,
  });

  const conflictPaths: string[] = [];
  const unreadablePaths: string[] = [];
  const excludedPaths: string[] = [];
  const excludedFilePaths: string[] = [];
  const bothChangedPaths: string[] = [];
  const pausedScheduleNames: string[] = [];
  const result = createInitialMigrationResult({
    homeTranscriptsUnavailable: !input.source.devHome,
    conflictPaths,
    unreadablePaths,
    excludedPaths,
    bothChangedPaths,
    pausedScheduleNames,
  });

  const staged = createStagedRegistryImportState();
  const hostOsHome = input.hostOsHome ?? os.homedir();
  const shouldMigrateProviders = Boolean(
    input.source.devHome && path.resolve(input.source.devHome) !== path.resolve(hostOsHome),
  );

  let stagedImportId: string | undefined;
  let devSession: DirFdSession | undefined;
  let hostSession: DirFdSession | undefined;
  let backupPaseoSession: DirFdSession | undefined;
  let backupHostPreMergeSession: DirFdSession | undefined;
  let devHomeSession: DirFdSession | undefined;
  let hostOsSession: DirFdSession | undefined;
  let backupProviderSession: DirFdSession | undefined;
  const manifest: DevMigrationManifestEntry[] = [];
  const digestEntries: string[] = [];

  try {
    devSession = await openDirFdSession(input.source.devPaseoHome, input.dirFdOptions);
    hostSession = await openDirFdSession(input.hostPaseoHome, {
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

    const hostAgents = await scanHostAgentIds(input.hostPaseoHome, hostSession);
    const runState: MigrationRunState = {
      projectsRoot,
      migratedAt,
      devServerId: input.devServerId,
      hostServerId: input.hostServerId,
      accountMap,
      hostAgents,
      priorByKey,
      excludeSet: new Set(input.excludeConflictPaths ?? []),
      staged,
      result,
      conflictPaths,
      unreadablePaths,
      excludedPaths,
      excludedFilePaths,
      bothChangedPaths,
      pausedScheduleNames,
      unmappedAccountIds: new Set<string>(),
      manifest,
      digestEntries,
    };

    for (const dir of PASEO_MIGRATE_DIRS) {
      await migratePaseoBucket({
        devPaseoHome: input.source.devPaseoHome,
        devSession,
        hostSession,
        backupSession: backupPaseoSession,
        backupHostPreMergeSession,
        dir,
        state: runState,
      });
    }

    await migrateManagedAccountTranscripts({
      devPaseoHome: input.source.devPaseoHome,
      devSession,
      hostSession,
      backupSession: backupPaseoSession,
      state: runState,
    });

    if (shouldMigrateProviders && devHomeSession && hostOsSession && backupProviderSession) {
      await migrateProviderTranscripts({
        devHome: input.source.devHome!,
        devHomeSession,
        hostOsSession,
        backupProviderSession,
        state: runState,
      });
    }

    const unmappedList = Array.from(runState.unmappedAccountIds).sort();
    result.unmappedAccountsCount = unmappedList.length;
    result.unmappedAccountIds = unmappedList.slice(0, MAX_REPORTED_PATHS);

    digestEntries.sort();
    result.sourceDigest = createHash("sha256")
      .update(JSON.stringify({ entries: digestEntries, unreadable: unreadablePaths }))
      .digest("hex");

    const hasRegistryChanges =
      staged.projects.length +
        staged.projectKeyBackfills.length +
        staged.workspaces.length +
        staged.labels.length >
      0;
    if (hasRegistryChanges && (result.conflictsCount ?? 0) === 0) {
      const stagedWrite = await writeStagedRegistryImportFile({
        hostSession,
        staged,
        sourceDigest: result.sourceDigest,
      });
      stagedImportId = stagedWrite.importId;
      result.stagedImportId = stagedImportId;
      result.filesCopied += 1;
      result.bytesCopied += stagedWrite.bytesWritten;
      result.registryImportPending = true;
    }
  } finally {
    await closeDirFdSessions([
      devSession,
      hostSession,
      backupPaseoSession,
      backupHostPreMergeSession,
      devHomeSession,
      hostOsSession,
      backupProviderSession,
    ]);
  }

  const tempReceipt = `${receiptPath}.${randomUUID()}`;
  const receipt: StoredDevMigrationReceipt = {
    version: 1,
    migratedAt,
    sourceKind: input.source.kind,
    sourceDigest: result.sourceDigest,
    backupDir,
    hostProjectsRoot: projectsRoot ?? null,
    ...(stagedImportId ? { stagedImportId } : {}),
    ...(excludedFilePaths.length > 0 ? { excludedPaths: excludedFilePaths } : {}),
    manifest,
    result,
  };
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
  await rename(tempReceipt, receiptPath);

  return { result, backupDir, receiptPath };
}

export async function verifyMigrationReceiptAndBackup(input: {
  receiptPath: string;
  expectedBackupDir: string;
  expectedSourceDigest: string;
  hostPaseoHome: string;
  hostOsHome: string;
  expectedFileCount: number;
}): Promise<void> {
  return verifyReceiptAndBackupImpl({
    ...input,
    scanHostAgentIds,
  });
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
    `vorteo-worker doctor --live --expect-profile ${profile}`,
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
      "Worker live endpoint identity/profile did not match on-disk worker state.",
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
  let lastError = "Worker did not become reachable.";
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

async function restoreLegacyPaseoService(input: {
  target: DevContainerTarget;
  run: DevDockerCommand;
  supervisorConf: string;
}): Promise<{ restored: boolean; detail: string }> {
  await input
    .run(input.target, [
      "exec",
      input.target.containerId,
      "supervisorctl",
      "-c",
      input.supervisorConf,
      "stop",
      "vorteo-worker",
    ])
    .catch(() => "");

  let startError: string | undefined;
  try {
    await input.run(input.target, [
      "exec",
      input.target.containerId,
      "supervisorctl",
      "-c",
      input.supervisorConf,
      "start",
      "paseo",
    ]);
  } catch (err) {
    startError = err instanceof Error ? err.message : String(err);
  }

  let statusOut = "";
  let statusError: string | undefined;
  try {
    statusOut = await input.run(input.target, [
      "exec",
      input.target.containerId,
      "supervisorctl",
      "-c",
      input.supervisorConf,
      "status",
      "paseo",
    ]);
  } catch (err) {
    statusError = err instanceof Error ? err.message : String(err);
  }

  if (!startError && !statusError && isSupervisorProgramRunning(statusOut, "paseo")) {
    return { restored: true, detail: statusOut.trim() };
  }
  const reasons = [
    startError ? `start failed: ${startError}` : undefined,
    statusError ? `status check failed: ${statusError}` : undefined,
    !statusError && !isSupervisorProgramRunning(statusOut, "paseo")
      ? `service not RUNNING (${statusOut.trim() || "empty status"})`
      : undefined,
  ].filter(Boolean);
  return { restored: false, detail: reasons.join("; ") || "unknown recovery error" };
}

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

  // 1. Container MUST be online and identifiable before touching legacy service.
  if (!(await devContainerRunning(input.target, input.run))) {
    throw new DevEnvironmentConflict(
      "Start the registered Dev container in Docker before converting it to a Worker.",
    );
  }

  // 2. Verify container architecture and supervisord setup BEFORE mutating anything.
  const unameOut = await input.run(input.target, [
    "exec",
    input.target.containerId,
    "uname",
    "-sm",
  ]);
  const { targetOs, targetArch } = parseContainerPlatform(unameOut);
  const supervision = await detectContainerSupervision(input.target, input.run);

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

  // 5. Register supervised [program:vorteo-worker], stop legacy paseo, start & verify live serving.
  await configureSupervisedWorker({
    target: input.target,
    run: input.run,
    supervision,
    workerBin,
  });
  await input.run(input.target, [
    "exec",
    input.target.containerId,
    "supervisorctl",
    "-c",
    supervision.supervisorConf,
    "stop",
    "paseo",
  ]);

  let doctorReport: LiveWorkerDoctorReport;
  try {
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
    const recovery = await restoreLegacyPaseoService({
      target: input.target,
      run: input.run,
      supervisorConf: supervision.supervisorConf,
    });
    if (recovery.restored) {
      throw new DevEnvironmentConflict(
        `Worker live verification failed after stopping legacy Dev (${failureReason}). Legacy Dev service (paseo) was restarted and verified running; recovery image ${recoveryImageId} is preserved. Retry conversion once resolved.`,
      );
    }
    throw new DevEnvironmentConflict(
      `Worker live verification failed (${failureReason}), and legacy Dev service recovery FAILED (${recovery.detail}). Legacy Dev is NOT confirmed running; Docker recovery image ${recoveryImageId} is preserved for manual restore.`,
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
