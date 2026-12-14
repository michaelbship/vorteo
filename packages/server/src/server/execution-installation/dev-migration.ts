import type { DevMigrationInventory, DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { link, lstat, mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseStoredAgentRecord } from "../agent/agent-storage.js";
import type { InstallationConfig } from "./config.js";
import {
  devContainerRunning,
  preserveDevLayer,
  type DevDockerCommand,
} from "./dev-environment-docker.js";
import { DevEnvironmentConflict, type DevContainerTarget } from "./dev-environment-state.js";

export interface DevMigrationSource {
  kind: "bind-mount" | "docker-cp" | "unavailable";
  devHome?: string;
  devPaseoHome?: string;
}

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
  "skill-library",
] as const;

const PROVIDER_MIGRATE_DIRS = [
  path.join(".claude", "projects"),
  path.join(".codex", "sessions"),
  ".pi",
  ".agents",
] as const;

const CONTAINER_CWD_PREFIXES = ["/workspace", "/home/paseo/projects", "/home/paseo"] as const;

interface WalkFileEntry {
  absPath: string;
  relPath: string;
  size: number;
}

interface WalkOutcome {
  files: WalkFileEntry[];
  symlinksSkipped: number;
}

async function safeDirectoryExists(dirPath: string): Promise<boolean> {
  try {
    const st = await lstat(dirPath);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

async function walkRegularFilesNoFollow(rootDir: string, relPrefix = ""): Promise<WalkOutcome> {
  const out: WalkOutcome = { files: [], symlinksSkipped: 0 };
  if (!(await safeDirectoryExists(rootDir))) return out;
  const entries = await readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "." || entry.name === "..") continue;
    const fullPath = path.join(rootDir, entry.name);
    const relPath = relPrefix ? path.join(relPrefix, entry.name) : entry.name;
    let st;
    try {
      st = await lstat(fullPath);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      out.symlinksSkipped += 1;
      continue;
    }
    if (st.isDirectory()) {
      const nested = await walkRegularFilesNoFollow(fullPath, relPath);
      out.files.push(...nested.files);
      out.symlinksSkipped += nested.symlinksSkipped;
      continue;
    }
    if (st.isFile()) {
      out.files.push({ absPath: fullPath, relPath, size: Number(st.size) });
    } else {
      // Refuse FIFOs, sockets, and device nodes from untrusted container state.
      out.symlinksSkipped += 1;
    }
  }
  return out;
}

async function resolveProjectsRoot(
  hostPaseoHome: string,
  overrideRoot?: string,
): Promise<string | undefined> {
  if (overrideRoot) return overrideRoot;
  try {
    const raw = await readFile(path.join(hostPaseoHome, "projects-folder.json"), "utf8");
    const parsed = JSON.parse(raw) as { folder?: unknown; path?: unknown };
    let candidate: string | undefined;
    if (typeof parsed.folder === "string") candidate = parsed.folder;
    else if (typeof parsed.path === "string") candidate = parsed.path;
    if (candidate && path.isAbsolute(candidate)) return candidate;
  } catch {
    // Optional file
  }
  return undefined;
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

export function resolveHostPaseoHome(config: InstallationConfig): string {
  const configured = config.deployment?.hostHome ?? config.host.startupValidation?.home;
  if (!configured) {
    throw new DevEnvironmentConflict("Host data directory is not configured on this installation.");
  }
  return configured;
}

function emptyInventory(sourceKind: DevMigrationInventory["sourceKind"]): DevMigrationInventory {
  return {
    sourceKind,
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

export async function inspectLegacyDevData(input: {
  source: DevMigrationSource;
  hostPaseoHome: string;
}): Promise<DevMigrationInventory> {
  const inv = emptyInventory(input.source.kind);
  if (input.source.kind === "unavailable" || !input.source.devPaseoHome) return inv;

  for (const dir of PASEO_MIGRATE_DIRS) {
    const walk = await walkRegularFilesNoFollow(path.join(input.source.devPaseoHome, dir));
    inv.symlinksSkipped += walk.symlinksSkipped;
    for (const file of walk.files) inv.totalBytes += file.size;

    if (dir === "agents") {
      const jsonFiles = walk.files.filter((f) => f.relPath.endsWith(".json"));
      inv.conversations += jsonFiles.length;
      for (const file of jsonFiles) {
        const hostTarget = path.join(input.hostPaseoHome, "agents", file.relPath);
        const existsOnHost = await stat(hostTarget)
          .then(() => true)
          .catch(() => false);
        if (existsOnHost) inv.alreadyOnHostConversations += 1;
        else inv.newConversations += 1;
      }
    } else {
      addPaseoBucketCount(inv, dir, walk.files.length);
    }
  }

  if (input.source.devHome) {
    for (const rel of PROVIDER_MIGRATE_DIRS) {
      const walk = await walkRegularFilesNoFollow(path.join(input.source.devHome, rel));
      inv.symlinksSkipped += walk.symlinksSkipped;
      inv.providerFiles += walk.files.length;
      for (const file of walk.files) inv.totalBytes += file.size;
    }
  }

  return inv;
}

async function ensureSafeDir(baseDir: string, relDir: string): Promise<string> {
  const normalized = path.normalize(relDir);
  if (
    normalized === ".." ||
    normalized.startsWith(`..${path.sep}`) ||
    path.isAbsolute(normalized)
  ) {
    throw new DevEnvironmentConflict(`Refused unsafe migration path: ${relDir}`);
  }
  const parts = normalized === "." ? [] : normalized.split(path.sep).filter(Boolean);
  let current = baseDir;
  await mkdir(current, { recursive: true });
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const st = await lstat(current);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new DevEnvironmentConflict(
          `Refused migration destination containing symlink or non-directory: ${part}`,
        );
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        await mkdir(current, { mode: 0o700 });
      } else {
        throw err;
      }
    }
  }
  return current;
}

async function readRegularFileNoFollow(filePath: string): Promise<Buffer> {
  const handle = await open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const st = await handle.stat();
    if (!st.isFile()) {
      throw new DevEnvironmentConflict("Migration source is not a regular file.");
    }
    return await handle.readFile();
  } finally {
    await handle.close().catch(() => {});
  }
}

async function writeFileNoClobber(
  destRoot: string,
  relPath: string,
  content: Buffer,
): Promise<"copied" | "skipped"> {
  const dirPart = path.dirname(relPath);
  const fileName = path.basename(relPath);
  if (!fileName || fileName === "." || fileName === "..") {
    throw new DevEnvironmentConflict("Refused invalid migration filename.");
  }
  const parentDir = await ensureSafeDir(destRoot, dirPart);
  const finalPath = path.join(parentDir, fileName);

  // Fast check before creating temp file
  try {
    await lstat(finalPath);
    return "skipped";
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }

  const expectedSha = createHash("sha256").update(content).digest("hex");
  const tempPath = path.join(parentDir, `.migrate-${randomUUID()}.tmp`);
  const handle = await open(
    tempPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close().catch(() => {});
  }

  try {
    const verified = await readRegularFileNoFollow(tempPath);
    const actualSha = createHash("sha256").update(verified).digest("hex");
    if (actualSha !== expectedSha) {
      throw new DevEnvironmentConflict("Migration integrity check failed after write.");
    }
    try {
      await link(tempPath, finalPath);
      return "copied";
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
        return "skipped";
      }
      throw err;
    }
  } finally {
    await rm(tempPath, { force: true }).catch(() => {});
  }
}

function remapContainerCwd(
  cwd: string,
  hostProjectsRoot?: string,
): { cwd: string; remapped: boolean } {
  if (!hostProjectsRoot) return { cwd, remapped: false };
  for (const prefix of CONTAINER_CWD_PREFIXES) {
    if (cwd === prefix) return { cwd: hostProjectsRoot, remapped: true };
    if (cwd.startsWith(`${prefix}/`)) {
      const suffix = cwd.slice(prefix.length + 1);
      return { cwd: path.join(hostProjectsRoot, suffix), remapped: true };
    }
  }
  return { cwd, remapped: false };
}

function transformMigratedAgentJson(
  raw: Buffer,
  hostProjectsRoot?: string,
): { bytes: Buffer; remapped: boolean } {
  const parsedJson = JSON.parse(raw.toString("utf8")) as unknown;
  const record = parseStoredAgentRecord(parsedJson);
  const { cwd: nextCwd, remapped } = remapContainerCwd(record.cwd, hostProjectsRoot);
  const nextLabels: Record<string, string> = {
    ...record.labels,
    "vorteo.migrated-from": "legacy-dev-container",
    ...(remapped ? { "vorteo.legacy-cwd": record.cwd } : {}),
  };
  const updated = {
    ...record,
    cwd: nextCwd,
    labels: nextLabels,
  };
  return {
    bytes: Buffer.from(`${JSON.stringify(updated, null, 2)}\n`, "utf8"),
    remapped,
  };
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
    case "projects":
      result.projectsMigrated += 1;
      break;
    case "schedules":
      result.schedulesMigrated += 1;
      break;
    default:
      break;
  }
}

export async function migrateLegacyDevData(input: {
  source: DevMigrationSource;
  hostPaseoHome: string;
  hostOsHome?: string;
  stateDir: string;
  backupBaseDir: string;
  hostProjectsRoot?: string;
}): Promise<{ result: DevMigrationResult; backupDir: string; receiptPath: string }> {
  if (input.source.kind === "unavailable" || !input.source.devPaseoHome) {
    throw new DevEnvironmentConflict(
      "Legacy Dev data directory could not be located on this Host. Verify Dev mounts before migrating.",
    );
  }
  const timestamp = new Date().toISOString().replace(/[-:.]/g, "");
  const backupDir = path.join(input.backupBaseDir, timestamp);
  await mkdir(backupDir, { recursive: true, mode: 0o700 });

  const projectsRoot = await resolveProjectsRoot(input.hostPaseoHome, input.hostProjectsRoot);
  const result: DevMigrationResult = {
    conversationsMigrated: 0,
    conversationsSkipped: 0,
    journalsMigrated: 0,
    uploadsMigrated: 0,
    creationsMigrated: 0,
    projectsMigrated: 0,
    schedulesMigrated: 0,
    providerFilesMigrated: 0,
    filesCopied: 0,
    filesSkipped: 0,
    symlinksRejected: 0,
    bytesCopied: 0,
    cwdRemapped: 0,
  };

  for (const dir of PASEO_MIGRATE_DIRS) {
    const walk = await walkRegularFilesNoFollow(path.join(input.source.devPaseoHome, dir));
    result.symlinksRejected += walk.symlinksSkipped;
    for (const file of walk.files) {
      const rawBytes = await readRegularFileNoFollow(file.absPath);
      const relInPaseo = path.join(dir, file.relPath);
      await writeFileNoClobber(path.join(backupDir, "paseo"), relInPaseo, rawBytes);

      let payload = rawBytes;
      let remapped = false;
      if (dir === "agents" && file.relPath.endsWith(".json")) {
        const transformed = transformMigratedAgentJson(rawBytes, projectsRoot);
        payload = transformed.bytes;
        remapped = transformed.remapped;
      }

      const outcome = await writeFileNoClobber(input.hostPaseoHome, relInPaseo, payload);
      const isAgentJson = dir === "agents" && file.relPath.endsWith(".json");
      if (outcome === "copied") {
        result.filesCopied += 1;
        result.bytesCopied += payload.length;
        if (isAgentJson) {
          result.conversationsMigrated += 1;
          result.cwdRemapped += remapped ? 1 : 0;
        } else {
          recordBucketMigration(result, dir);
        }
      } else {
        result.filesSkipped += 1;
        if (isAgentJson) result.conversationsSkipped += 1;
      }
    }
  }

  const hostOsHome = input.hostOsHome ?? os.homedir();
  if (input.source.devHome && path.resolve(input.source.devHome) !== path.resolve(hostOsHome)) {
    for (const relDir of PROVIDER_MIGRATE_DIRS) {
      const walk = await walkRegularFilesNoFollow(path.join(input.source.devHome, relDir));
      result.symlinksRejected += walk.symlinksSkipped;
      for (const file of walk.files) {
        const rawBytes = await readRegularFileNoFollow(file.absPath);
        const relInHome = path.join(relDir, file.relPath);
        await writeFileNoClobber(path.join(backupDir, "provider-home"), relInHome, rawBytes);
        const outcome = await writeFileNoClobber(hostOsHome, relInHome, rawBytes);
        if (outcome === "copied") {
          result.filesCopied += 1;
          result.providerFilesMigrated += 1;
          result.bytesCopied += rawBytes.length;
        } else {
          result.filesSkipped += 1;
        }
      }
    }
  }

  const receiptPath = path.join(input.stateDir, "dev-migration-receipt.json");
  const tempReceipt = `${receiptPath}.${randomUUID()}`;
  const receiptBody = `${JSON.stringify(
    {
      version: 1,
      migratedAt: new Date().toISOString(),
      sourceKind: input.source.kind,
      backupDir,
      hostProjectsRoot: projectsRoot ?? null,
      result,
    },
    null,
    2,
  )}\n`;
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

export function buildContainerNodeBootstrapCommand(profile: "full-user" | "scoped-user"): string {
  const rootsFlag = profile === "scoped-user" ? " --roots /workspace,/home/paseo" : "";
  return [
    `curl -fsSL https://github.com/terran-labs/vorteo/releases/latest/download/install-node.sh | sh -s -- --profile ${profile}${rootsFlag} --listen 0.0.0.0:9443`,
    `vorteo-worker doctor`,
  ].join(" && ");
}

export async function convertLegacyDevToNode(input: {
  target: DevContainerTarget | null;
  profile: "full-user" | "scoped-user";
  run: DevDockerCommand;
}): Promise<{
  recoveryImageId?: string;
  nodeInstalledInContainer: boolean;
  nodeBootstrapCommand: string;
}> {
  const nodeBootstrapCommand = buildContainerNodeBootstrapCommand(input.profile);
  if (!input.target) {
    return {
      nodeInstalledInContainer: false,
      nodeBootstrapCommand,
    };
  }

  let recoveryImageId: string | undefined;
  let nodeInstalledInContainer = false;

  const running = await devContainerRunning(input.target, input.run).catch(() => false);
  if (running) {
    // Stop the legacy heavy Paseod service inside the container so primary conversations live
    // exclusively on the Host from this point forward.
    await input
      .run(input.target, ["exec", input.target.containerId, "supervisorctl", "stop", "paseo"])
      .catch(() => "");

    // Check if vorteo-node is already present inside the container and initialize it safely.
    const hasBinary = await input
      .run(input.target, ["exec", input.target.containerId, "which", "vorteo-node"])
      .then((out) => out.trim().length > 0)
      .catch(() => false);
    if (hasBinary) {
      await input.run(input.target, [
        "exec",
        input.target.containerId,
        "vorteo-node",
        "init",
        "--profile",
        input.profile,
        ...(input.profile === "scoped-user" ? ["--roots", "/workspace,/home/paseo"] : []),
        "--listen",
        "0.0.0.0:9443",
      ]);
      nodeInstalledInContainer = true;
    }
  }

  // Save a recovery layer image before retiring the container from coordinator lifecycle.
  recoveryImageId = await preserveDevLayer(input.target, input.run).catch(() => undefined);

  return {
    recoveryImageId,
    nodeInstalledInContainer,
    nodeBootstrapCommand,
  };
}
