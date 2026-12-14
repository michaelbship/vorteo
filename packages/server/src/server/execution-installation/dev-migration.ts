import type { DevMigrationInventory, DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, stat } from "node:fs/promises";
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

const CONTAINER_CWD_PREFIXES = ["/workspace", "/home/paseo/projects", "/home/paseo"] as const;
const MAX_REPORTED_PATHS = 50;

const DIRFD_HELPER_SCRIPT = `
import base64, hashlib, json, os, stat, sys, uuid

O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
O_DIRECTORY = getattr(os, "O_DIRECTORY", 0)
ROOT_FD = 3

def split_rel(rel):
    if not rel or os.path.isabs(rel):
        raise ValueError("invalid relative path")
    parts = [p for p in rel.split("/") if p]
    for p in parts:
        if p in (".", "..") or "\\x00" in p:
            raise ValueError("path traversal refused")
    if not parts:
        raise ValueError("empty relative path")
    return parts

def open_dir_step(parent_fd, name, create):
    flags = os.O_RDONLY | O_DIRECTORY | O_NOFOLLOW
    try:
        return os.open(name, flags, dir_fd=parent_fd)
    except OSError:
        if not create:
            raise
        try:
            os.mkdir(name, 0o700, dir_fd=parent_fd)
        except FileExistsError:
            pass
        return os.open(name, flags, dir_fd=parent_fd)

def open_parent(parts, create):
    cur = ROOT_FD
    opened = []
    try:
        for seg in parts[:-1]:
            nxt = open_dir_step(cur, seg, create)
            opened.append(nxt)
            cur = nxt
        return cur, opened
    except Exception:
        for fd in reversed(opened):
            os.close(fd)
        raise

def read_fd_all(fd):
    chunks = []
    while True:
        chunk = os.read(fd, 65536)
        if not chunk:
            break
        chunks.append(chunk)
    return b"".join(chunks)

def handle_read(req):
    parts = split_rel(req["relPath"])
    parent_fd, opened = open_parent(parts, False)
    try:
        fd = os.open(parts[-1], os.O_RDONLY | O_NOFOLLOW, dir_fd=parent_fd)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError("not a regular file")
            data = read_fd_all(fd)
            return {"ok": True, "dataBase64": base64.b64encode(data).decode("ascii")}
        finally:
            os.close(fd)
    finally:
        for fd in reversed(opened):
            os.close(fd)

def handle_write(req):
    parts = split_rel(req["relPath"])
    data = base64.b64decode(req["dataBase64"])
    expected_sha = hashlib.sha256(data).hexdigest()
    parent_fd, opened = open_parent(parts, True)
    name = parts[-1]
    tmp = ".migrate-" + uuid.uuid4().hex + ".tmp"
    try:
        # Check existing destination strictly via parent_fd without following symlinks
        try:
            ex_st = os.lstat(name, dir_fd=parent_fd)
            if not stat.S_ISREG(ex_st.st_mode):
                return {"ok": True, "outcome": "conflict", "reason": "non-regular-destination"}
            ex_fd = os.open(name, os.O_RDONLY | O_NOFOLLOW, dir_fd=parent_fd)
            try:
                ex_sha = hashlib.sha256(read_fd_all(ex_fd)).hexdigest()
            finally:
                os.close(ex_fd)
            if ex_sha == expected_sha:
                return {"ok": True, "outcome": "identical"}
            return {"ok": True, "outcome": "conflict", "reason": "content-differs"}
        except FileNotFoundError:
            pass

        wfd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | O_NOFOLLOW, 0o600, dir_fd=parent_fd)
        try:
            view = memoryview(data)
            written = 0
            while written < len(data):
                n = os.write(wfd, view[written:])
                if n <= 0:
                    raise OSError("short write")
                written += n
            os.fsync(wfd)
        finally:
            os.close(wfd)

        try:
            vfd = os.open(tmp, os.O_RDONLY | O_NOFOLLOW, dir_fd=parent_fd)
            try:
                actual_sha = hashlib.sha256(read_fd_all(vfd)).hexdigest()
            finally:
                os.close(vfd)
            if actual_sha != expected_sha:
                raise RuntimeError("integrity mismatch after write")
            try:
                os.link(tmp, name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
                return {"ok": True, "outcome": "copied"}
            except FileExistsError:
                ex_fd = os.open(name, os.O_RDONLY | O_NOFOLLOW, dir_fd=parent_fd)
                try:
                    ex_sha = hashlib.sha256(read_fd_all(ex_fd)).hexdigest()
                finally:
                    os.close(ex_fd)
                return {"ok": True, "outcome": "identical" if ex_sha == expected_sha else "conflict"}
        finally:
            try:
                os.unlink(tmp, dir_fd=parent_fd)
            except FileNotFoundError:
                pass
    finally:
        for fd in reversed(opened):
            os.close(fd)

req = json.loads(sys.stdin.read())
try:
    res = handle_read(req) if req["op"] == "read" else handle_write(req)
    sys.stdout.write(json.dumps(res))
except Exception as exc:
    sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}))
`;

async function runDirFdHelper<T>(rootDir: string, payload: Record<string, unknown>): Promise<T> {
  await mkdir(rootDir, { recursive: true });
  const rootHandle = await open(
    rootDir,
    fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
  );
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn("python3", ["-I", "-B", "-c", DIRFD_HELPER_SCRIPT], {
        stdio: ["pipe", "pipe", "pipe", rootHandle.fd],
      });
      const chunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      child.stdout?.on("data", (c: Buffer) => chunks.push(c));
      child.stderr?.on("data", (c: Buffer) => errChunks.push(c));
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) {
          reject(new Error(Buffer.concat(errChunks).toString("utf8") || `helper exited ${code}`));
        } else {
          resolve(Buffer.concat(chunks).toString("utf8"));
        }
      });
      child.stdin?.end(JSON.stringify(payload));
    });
    const parsed = JSON.parse(stdout) as { ok: boolean; error?: string } & T;
    if (!parsed.ok) {
      throw new DevEnvironmentConflict(parsed.error ?? "Descriptor-bound migration I/O failed.");
    }
    return parsed;
  } finally {
    await rootHandle.close().catch(() => {});
  }
}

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
      const parsed = JSON.parse(raw) as { folder?: unknown; path?: unknown };
      if (typeof parsed.folder === "string") candidate = parsed.folder;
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
  return PASEO_JSON_BUCKETS.has(bucket) ? (rel: string) => rel.endsWith(".json") : () => true;
}

export async function inspectLegacyDevData(input: {
  source: DevMigrationSource;
  hostPaseoHome: string;
}): Promise<DevMigrationInventory> {
  const inv = emptyInventory(input.source.kind);
  if (input.source.kind === "unavailable" || !input.source.devPaseoHome) return inv;

  const digestEntries: string[] = [];
  const unreadablePaths: string[] = [];

  for (const dir of PASEO_MIGRATE_DIRS) {
    const walk = await walkInertFilesNoFollow(
      path.join(input.source.devPaseoHome, dir),
      dir,
      filterForPaseoBucket(dir),
    );
    inv.symlinksSkipped += walk.symlinksSkipped;
    inv.unreadableEntries = (inv.unreadableEntries ?? 0) + walk.unreadableEntries;
    inv.nonInertSkipped = (inv.nonInertSkipped ?? 0) + walk.nonInertSkipped;
    for (const p of walk.unreadablePaths) recordCapped(unreadablePaths, p);
    for (const file of walk.files) {
      inv.totalBytes += file.size;
      digestEntries.push(`paseo:${file.relPath}:${file.size}:${file.mtimeMs}`);
    }

    if (dir === "agents") {
      inv.conversations += walk.files.length;
      for (const file of walk.files) {
        const hostTarget = path.join(input.hostPaseoHome, file.relPath);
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
    for (const rel of PROVIDER_TRANSCRIPT_DIRS) {
      const normalizedRel = rel.split(path.sep).join("/");
      const walk = await walkInertFilesNoFollow(
        path.join(input.source.devHome, rel),
        normalizedRel,
        (fileRel) => fileRel.endsWith(".jsonl"),
      );
      inv.symlinksSkipped += walk.symlinksSkipped;
      inv.unreadableEntries = (inv.unreadableEntries ?? 0) + walk.unreadableEntries;
      inv.nonInertSkipped = (inv.nonInertSkipped ?? 0) + walk.nonInertSkipped;
      for (const p of walk.unreadablePaths) recordCapped(unreadablePaths, p);
      inv.providerFiles += walk.files.length;
      for (const file of walk.files) {
        inv.totalBytes += file.size;
        digestEntries.push(`provider:${file.relPath}:${file.size}:${file.mtimeMs}`);
      }
    }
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

function transformMigratedAgentJson(
  raw: Buffer,
  resolvedHostProjectsRoot?: string,
): { bytes: Buffer; remapped: boolean } {
  const parsedJson = JSON.parse(raw.toString("utf8")) as unknown;
  const record = parseStoredAgentRecord(parsedJson);
  const { cwd: nextCwd, remapped } = remapContainerCwd(record.cwd, resolvedHostProjectsRoot);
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

async function readViaDirFd(rootDir: string, relPath: string): Promise<Buffer> {
  const res = await runDirFdHelper<{ dataBase64: string }>(rootDir, { op: "read", relPath });
  return Buffer.from(res.dataBase64, "base64");
}

async function writeViaDirFd(
  rootDir: string,
  relPath: string,
  content: Buffer,
): Promise<"copied" | "identical" | "conflict"> {
  const res = await runDirFdHelper<{ outcome: "copied" | "identical" | "conflict" }>(rootDir, {
    op: "write",
    relPath,
    dataBase64: content.toString("base64"),
  });
  return res.outcome;
}

async function migratePaseoBucket(input: {
  devPaseoHome: string;
  hostPaseoHome: string;
  backupPaseoDir: string;
  dir: (typeof PASEO_MIGRATE_DIRS)[number];
  projectsRoot?: string;
  result: DevMigrationResult;
  conflictPaths: string[];
  unreadablePaths: string[];
}): Promise<void> {
  const walk = await walkInertFilesNoFollow(
    path.join(input.devPaseoHome, input.dir),
    input.dir,
    filterForPaseoBucket(input.dir),
  );
  input.result.symlinksRejected += walk.symlinksSkipped;
  input.result.unreadableEntries = (input.result.unreadableEntries ?? 0) + walk.unreadableEntries;
  for (const p of walk.unreadablePaths) recordCapped(input.unreadablePaths, p);

  for (const file of walk.files) {
    let rawBytes: Buffer;
    try {
      rawBytes = await readViaDirFd(input.devPaseoHome, file.relPath);
    } catch {
      input.result.unreadableEntries = (input.result.unreadableEntries ?? 0) + 1;
      recordCapped(input.unreadablePaths, file.relPath);
      continue;
    }

    await writeViaDirFd(input.backupPaseoDir, file.relPath, rawBytes);

    let payload = rawBytes;
    let remapped = false;
    const isAgentJson = input.dir === "agents" && file.relPath.endsWith(".json");
    if (isAgentJson) {
      const transformed = transformMigratedAgentJson(rawBytes, input.projectsRoot);
      payload = transformed.bytes;
      remapped = transformed.remapped;
    } else if (PASEO_JSON_BUCKETS.has(input.dir)) {
      JSON.parse(rawBytes.toString("utf8"));
    }

    const outcome = await writeViaDirFd(input.hostPaseoHome, file.relPath, payload);
    if (outcome === "copied") {
      input.result.filesCopied += 1;
      input.result.bytesCopied += payload.length;
      if (isAgentJson) {
        input.result.conversationsMigrated += 1;
        input.result.cwdRemapped += remapped ? 1 : 0;
      } else {
        recordBucketMigration(input.result, input.dir);
      }
    } else if (outcome === "identical") {
      input.result.filesSkipped += 1;
      if (isAgentJson) input.result.conversationsSkipped += 1;
    } else {
      input.result.filesSkipped += 1;
      input.result.conflictsCount = (input.result.conflictsCount ?? 0) + 1;
      recordCapped(input.conflictPaths, file.relPath);
      if (isAgentJson) input.result.conversationsSkipped += 1;
    }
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
  const preInventory = await inspectLegacyDevData({
    source: input.source,
    hostPaseoHome: input.hostPaseoHome,
  });

  const timestamp = new Date().toISOString().replace(/[-:.]/g, "");
  const backupDir = path.join(input.backupBaseDir, timestamp);
  await mkdir(backupDir, { recursive: true, mode: 0o700 });

  const projectsRoot = await resolveProjectsRoot(input.hostPaseoHome, input.hostProjectsRoot);
  const conflictPaths: string[] = [];
  const unreadablePaths: string[] = [];
  const result: DevMigrationResult = {
    sourceDigest: preInventory.sourceDigest,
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
    conflictsCount: 0,
    conflictPaths,
    unreadableEntries: 0,
    unreadablePaths,
    symlinksRejected: 0,
    bytesCopied: 0,
    cwdRemapped: 0,
  };

  for (const dir of PASEO_MIGRATE_DIRS) {
    await migratePaseoBucket({
      devPaseoHome: input.source.devPaseoHome,
      hostPaseoHome: input.hostPaseoHome,
      backupPaseoDir: path.join(backupDir, "paseo"),
      dir,
      projectsRoot,
      result,
      conflictPaths,
      unreadablePaths,
    });
  }

  const hostOsHome = input.hostOsHome ?? os.homedir();
  if (input.source.devHome && path.resolve(input.source.devHome) !== path.resolve(hostOsHome)) {
    for (const relDir of PROVIDER_TRANSCRIPT_DIRS) {
      const normalizedRel = relDir.split(path.sep).join("/");
      const walk = await walkInertFilesNoFollow(
        path.join(input.source.devHome, relDir),
        normalizedRel,
        (fileRel) => fileRel.endsWith(".jsonl"),
      );
      result.symlinksRejected += walk.symlinksSkipped;
      result.unreadableEntries = (result.unreadableEntries ?? 0) + walk.unreadableEntries;
      for (const p of walk.unreadablePaths) recordCapped(unreadablePaths, p);
      for (const file of walk.files) {
        let rawBytes: Buffer;
        try {
          rawBytes = await readViaDirFd(input.source.devHome, file.relPath);
        } catch {
          result.unreadableEntries = (result.unreadableEntries ?? 0) + 1;
          recordCapped(unreadablePaths, file.relPath);
          continue;
        }
        await writeViaDirFd(path.join(backupDir, "provider-home"), file.relPath, rawBytes);
        const outcome = await writeViaDirFd(hostOsHome, file.relPath, rawBytes);
        if (outcome === "copied") {
          result.filesCopied += 1;
          result.providerFilesMigrated += 1;
          result.bytesCopied += rawBytes.length;
        } else if (outcome === "identical") {
          result.filesSkipped += 1;
        } else {
          result.filesSkipped += 1;
          result.conflictsCount = (result.conflictsCount ?? 0) + 1;
          recordCapped(conflictPaths, file.relPath);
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
      sourceDigest: preInventory.sourceDigest,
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
    `curl -fsSL https://raw.githubusercontent.com/terran-labs/vorteo/main/scripts/vorteo-node/install-node.sh | bash -s -- --profile ${profile}${rootsFlag} --listen 0.0.0.0:9443`,
    `vorteo-worker doctor`,
  ].join(" && ");
}

export async function convertLegacyDevToNode(input: {
  target: DevContainerTarget;
  profile: "full-user" | "scoped-user";
  run: DevDockerCommand;
  onRecoveryImage?: (digest: string) => Promise<void>;
}): Promise<{
  recoveryImageId: string;
  nodeInstalledInContainer: boolean;
  workerHealthVerified: boolean;
  nodeBootstrapCommand: string;
}> {
  const nodeBootstrapCommand = buildContainerNodeBootstrapCommand(input.profile);

  // 1. Container MUST be online and identifiable before touching legacy service.
  if (!(await devContainerRunning(input.target, input.run))) {
    throw new DevEnvironmentConflict(
      "Start the registered Dev container in Docker before converting it to a Worker.",
    );
  }

  // 2. Worker binary MUST already exist in the container before stopping legacy paseo.
  const workerBin = await input
    .run(input.target, [
      "exec",
      input.target.containerId,
      "sh",
      "-lc",
      "command -v vorteo-worker || command -v vorteo-node",
    ])
    .then((out) => out.trim())
    .catch(() => "");
  if (!workerBin) {
    throw new DevEnvironmentConflict(
      `Worker binary not installed inside the Dev container. Install it first (${nodeBootstrapCommand}), then retry conversion.`,
    );
  }

  // 3. Capture durable Docker recovery image BEFORE stopping legacy paseo; fail closed on error.
  const recoveryImageId = await preserveDevLayer(input.target, input.run);
  if (input.onRecoveryImage) {
    await input.onRecoveryImage(recoveryImageId);
  }

  // 4. Initialize worker config before stopping legacy service (non-destructive).
  await input.run(input.target, [
    "exec",
    input.target.containerId,
    workerBin,
    "init",
    "--profile",
    input.profile,
    ...(input.profile === "scoped-user" ? ["--roots", "/workspace,/home/paseo"] : []),
    "--listen",
    "0.0.0.0:9443",
  ]);

  // 5. Stop legacy paseo, verify worker health; automatically restore legacy paseo on any failure!
  await input.run(input.target, [
    "exec",
    input.target.containerId,
    "supervisorctl",
    "stop",
    "paseo",
  ]);

  try {
    const doctorOut = await input.run(input.target, [
      "exec",
      input.target.containerId,
      workerBin,
      "doctor",
    ]);
    if (!doctorOut.trim()) {
      throw new DevEnvironmentConflict("Worker health verification returned empty diagnostics.");
    }
  } catch (err) {
    // Keep prior service recoverable: bring legacy paseo back up before reporting failure.
    await input
      .run(input.target, ["exec", input.target.containerId, "supervisorctl", "start", "paseo"])
      .catch(() => "");
    throw new DevEnvironmentConflict(
      `Worker health check failed after stopping legacy Dev; restored legacy Dev service (${err instanceof Error ? err.message : String(err)}). Retry conversion once resolved.`,
    );
  }

  return {
    recoveryImageId,
    nodeInstalledInContainer: true,
    workerHealthVerified: true,
    nodeBootstrapCommand,
  };
}
