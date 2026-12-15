import type { DevMigrationInventory, DevMigrationResult } from "@getpaseo/protocol/dev-environment";
import { execFile, spawn } from "node:child_process";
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
  readDevRegistryImportStatus,
  type DevRegistryImportPayload,
} from "../migrations/dev-registry-import.migration.js";
import {
  createStagedRegistryImportState,
  isContainerLocalPath,
  MERGEABLE_PROJECT_REGISTRIES,
  planProjectRegistryMigration,
  type StagedRegistryImportState,
} from "./dev-migration-registries.js";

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

const CONTAINER_CWD_PREFIXES = ["/workspace", "/home/paseo/projects", "/home/paseo"] as const;
const MAX_REPORTED_PATHS = 50;
const DIRFD_REQUEST_TIMEOUT_MS = 30_000;
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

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
    replace_if_sha = req.get("replaceIfSha256")
    parent_fd, opened = open_parent(parts, True)
    name = parts[-1]
    tmp = ".migrate-" + uuid.uuid4().hex + ".tmp"
    try:
        # Check existing destination strictly via parent_fd without following symlinks
        existing_regular = False
        try:
            ex_st = os.lstat(name, dir_fd=parent_fd)
            if not stat.S_ISREG(ex_st.st_mode):
                return {"ok": True, "outcome": "conflict", "reason": "non-regular-destination"}
            existing_regular = True
            ex_fd = os.open(name, os.O_RDONLY | O_NOFOLLOW, dir_fd=parent_fd)
            try:
                ex_sha = hashlib.sha256(read_fd_all(ex_fd)).hexdigest()
            finally:
                os.close(ex_fd)
            if ex_sha == expected_sha:
                return {"ok": True, "outcome": "identical"}
            if not replace_if_sha or ex_sha != replace_if_sha:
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
            if existing_regular and replace_if_sha:
                os.replace(tmp, name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
                return {"ok": True, "outcome": "copied"}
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

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        res = handle_read(req) if req["op"] == "read" else handle_write(req)
        sys.stdout.write(json.dumps(res) + "\\n")
        sys.stdout.flush()
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\\n")
        sys.stdout.flush()
`;

class DirFdHelperFatalError extends DevEnvironmentConflict {}

interface DirFdSession {
  read(relPath: string): Promise<Buffer>;
  write(
    relPath: string,
    content: Buffer,
    options?: { replaceIfSha256?: string },
  ): Promise<"copied" | "identical" | "conflict">;
  close(): Promise<void>;
}

async function openDirFdSession(
  rootDir: string,
  options?: { createRoot?: boolean },
): Promise<DirFdSession> {
  if (options?.createRoot) {
    await mkdir(rootDir, { recursive: true });
  }
  const rootHandle = await open(
    rootDir,
    fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
  );
  let child;
  try {
    child = spawn("python3", ["-I", "-B", "-c", DIRFD_HELPER_SCRIPT], {
      stdio: ["pipe", "pipe", "pipe", rootHandle.fd],
    });
  } catch (err) {
    await rootHandle.close().catch(() => {});
    throw new DirFdHelperFatalError(
      `Failed to start descriptor-bound migration I/O helper: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  let buffered = "";
  const errChunks: Buffer[] = [];
  let closed = false;
  let fatalError: DirFdHelperFatalError | null = null;
  const pending: Array<{
    resolve: (line: string) => void;
    reject: (err: Error) => void;
  }> = [];

  const failAll = (err: DirFdHelperFatalError) => {
    closed = true;
    fatalError = fatalError ?? err;
    while (pending.length > 0) {
      pending.shift()!.reject(err);
    }
  };

  child.stderr?.on("data", (chunk: Buffer) => errChunks.push(chunk));
  child.stdin?.on("error", (err) => {
    failAll(
      new DirFdHelperFatalError(
        `Descriptor-bound migration I/O helper stdin failed: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    let idx = buffered.indexOf("\n");
    while (idx !== -1) {
      const line = buffered.slice(0, idx);
      buffered = buffered.slice(idx + 1);
      const waiter = pending.shift();
      if (waiter) waiter.resolve(line);
      idx = buffered.indexOf("\n");
    }
  });
  child.on("error", (err) => {
    failAll(
      new DirFdHelperFatalError(
        `Descriptor-bound migration I/O helper failed: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  });
  child.on("close", (code) => {
    if (pending.length > 0) {
      const detail = Buffer.concat(errChunks).toString("utf8") || `helper exited ${code}`;
      failAll(new DirFdHelperFatalError(`Descriptor-bound migration I/O helper exited: ${detail}`));
    }
    closed = true;
  });

  const request = async <T>(payload: Record<string, unknown>): Promise<T> => {
    if (fatalError) throw fatalError;
    if (closed || !child.stdin) {
      throw new DirFdHelperFatalError("Descriptor-bound migration I/O helper is closed.");
    }
    const line = await new Promise<string>((resolve, reject) => {
      const waiter = {
        resolve: (value: string) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        const idx = pending.indexOf(waiter);
        if (idx !== -1) pending.splice(idx, 1);
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        failAll(
          new DirFdHelperFatalError(
            `Descriptor-bound migration I/O helper timed out after ${DIRFD_REQUEST_TIMEOUT_MS}ms.`,
          ),
        );
      }, DIRFD_REQUEST_TIMEOUT_MS);
      pending.push(waiter);
      child.stdin!.write(`${JSON.stringify(payload)}\n`, (err) => {
        if (err) {
          const i = pending.indexOf(waiter);
          if (i !== -1) pending.splice(i, 1);
          waiter.reject(
            new DirFdHelperFatalError(
              `Descriptor-bound migration I/O helper write failed: ${err.message}`,
            ),
          );
        }
      });
    });
    const parsed = JSON.parse(line) as { ok: boolean; error?: string } & T;
    if (!parsed.ok) {
      throw new DevEnvironmentConflict(parsed.error ?? "Descriptor-bound migration I/O failed.");
    }
    return parsed;
  };

  return {
    async read(relPath: string): Promise<Buffer> {
      const res = await request<{ dataBase64: string }>({ op: "read", relPath });
      return Buffer.from(res.dataBase64, "base64");
    },
    async write(
      relPath: string,
      content: Buffer,
      writeOptions?: { replaceIfSha256?: string },
    ): Promise<"copied" | "identical" | "conflict"> {
      const res = await request<{ outcome: "copied" | "identical" | "conflict" }>({
        op: "write",
        relPath,
        dataBase64: content.toString("base64"),
        ...(writeOptions?.replaceIfSha256 ? { replaceIfSha256: writeOptions.replaceIfSha256 } : {}),
      });
      return res.outcome;
    },
    async close(): Promise<void> {
      if (!closed) {
        closed = true;
        child.stdin?.end();
        await new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolve();
            return;
          }
          child.once("close", () => resolve());
        });
      }
      await rootHandle.close().catch(() => {});
    },
  };
}

async function closeSessions(sessions: Array<DirFdSession | undefined>): Promise<void> {
  await Promise.allSettled(
    sessions.filter((s): s is DirFdSession => Boolean(s)).map((s) => s.close()),
  );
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

export interface DevMigrationManifestEntry {
  scope: "paseo" | "provider";
  relPath: string;
  sourceSha256: string;
  hostSha256: string;
  backupSubdir: "paseo" | "provider-home";
  verification?: "sha256" | "registry-import" | "registry-containment";
  agentId?: string;
  scheduleId?: string;
  requiredRegistryIds?: string[];
}

interface StoredDevMigrationReceipt {
  version: number;
  migratedAt: string;
  sourceKind: string;
  sourceDigest: string;
  backupDir: string;
  hostProjectsRoot: string | null;
  stagedImportId?: string;
  manifest: DevMigrationManifestEntry[];
  result: DevMigrationResult;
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
      let rawBytes: Buffer;
      try {
        rawBytes = await input.devHomeSession.read(file.relPath);
      } catch (err) {
        if (err instanceof DirFdHelperFatalError) throw err;
        input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
        recordCapped(input.unreadablePaths, file.relPath);
        continue;
      }
      input.inv.providerFiles += 1;
      input.inv.totalBytes += rawBytes.length;
      input.digestEntries.push(`provider:${file.relPath}:${sha256Buffer(rawBytes)}`);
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
    let rawBytes: Buffer;
    try {
      rawBytes = await input.devPaseoSession.read(file.relPath);
    } catch (err) {
      if (err instanceof DirFdHelperFatalError) throw err;
      input.inv.unreadableEntries = (input.inv.unreadableEntries ?? 0) + 1;
      recordCapped(input.unreadablePaths, file.relPath);
      continue;
    }
    readableCount += 1;
    input.inv.totalBytes += rawBytes.length;
    input.digestEntries.push(`paseo:${file.relPath}:${sha256Buffer(rawBytes)}`);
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
}): Promise<DevMigrationInventory> {
  const inv = emptyInventory(input.source.kind, input.source.unavailableReason);
  if (input.source.kind === "unavailable" || !input.source.devPaseoHome) return inv;

  const digestEntries: string[] = [];
  const unreadablePaths: string[] = [];
  let devPaseoSession: DirFdSession | undefined;
  let devHomeSession: DirFdSession | undefined;

  try {
    devPaseoSession = await openDirFdSession(input.source.devPaseoHome);
    devHomeSession = input.source.devHome
      ? await openDirFdSession(input.source.devHome)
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
    await closeSessions([devPaseoSession, devHomeSession]);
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
): { agentId: string; bytes: Buffer; remapped: boolean; unremappedContainerPath: boolean } {
  const parsedJson = JSON.parse(raw.toString("utf8")) as unknown;
  const record = parseStoredAgentRecord(parsedJson);
  const { cwd: nextCwd, remapped } = remapContainerCwd(record.cwd, resolvedHostProjectsRoot);
  const unremappedContainerPath = !remapped && isContainerLocalPath(record.cwd);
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
    agentId: record.id,
    bytes: Buffer.from(`${JSON.stringify(updated, null, 2)}\n`, "utf8"),
    remapped,
    unremappedContainerPath,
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

function recordPaseoWriteOutcome(input: {
  dir: (typeof PASEO_MIGRATE_DIRS)[number];
  relPath: string;
  isAgentJson: boolean;
  agentId?: string;
  scheduleId?: string;
  sourceSha256: string;
  hostSha256: string;
  bytesWritten: number;
  remappedCount: number;
  outcome: "copied" | "identical" | "conflict";
  result: DevMigrationResult;
  conflictPaths: string[];
  manifest: DevMigrationManifestEntry[];
}): void {
  const entryMeta = {
    ...(input.agentId ? { agentId: input.agentId } : {}),
    ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}),
  };
  if (input.outcome === "copied") {
    input.result.filesCopied += 1;
    input.result.bytesCopied += input.bytesWritten;
    input.result.cwdRemapped += input.remappedCount;
    if (input.isAgentJson) {
      input.result.conversationsMigrated += 1;
    } else {
      recordBucketMigration(input.result, input.dir);
    }
    input.manifest.push({
      scope: "paseo",
      relPath: input.relPath,
      sourceSha256: input.sourceSha256,
      hostSha256: input.hostSha256,
      backupSubdir: "paseo",
      ...entryMeta,
    });
    return;
  }
  if (input.outcome === "identical") {
    input.result.filesSkipped += 1;
    if (input.isAgentJson) input.result.conversationsSkipped += 1;
    input.manifest.push({
      scope: "paseo",
      relPath: input.relPath,
      sourceSha256: input.sourceSha256,
      hostSha256: input.hostSha256,
      backupSubdir: "paseo",
      ...entryMeta,
    });
    return;
  }
  input.result.filesSkipped += 1;
  input.result.conflictsCount = (input.result.conflictsCount ?? 0) + 1;
  recordCapped(input.conflictPaths, input.relPath);
  if (input.isAgentJson) input.result.conversationsSkipped += 1;
}

function preparePaseoPayload(input: {
  dir: (typeof PASEO_MIGRATE_DIRS)[number];
  relPath: string;
  rawBytes: Buffer;
  projectsRoot?: string;
  result: DevMigrationResult;
  conflictPaths: string[];
}):
  | { ok: true; payload: Buffer; remappedCount: number; agentId?: string; scheduleId?: string }
  | { ok: false } {
  const isAgentJson = input.dir === "agents" && input.relPath.endsWith(".json");
  if (isAgentJson) {
    try {
      const transformed = transformMigratedAgentJson(input.rawBytes, input.projectsRoot);
      if (transformed.unremappedContainerPath) {
        input.result.unremappedPathsCount = (input.result.unremappedPathsCount ?? 0) + 1;
      }
      return {
        ok: true,
        payload: transformed.bytes,
        remappedCount: transformed.remapped ? 1 : 0,
        agentId: transformed.agentId,
      };
    } catch {
      input.result.filesSkipped += 1;
      input.result.conversationsSkipped += 1;
      input.result.conflictsCount = (input.result.conflictsCount ?? 0) + 1;
      recordCapped(input.conflictPaths, `${input.relPath}: invalid Dev agent JSON`);
      return { ok: false };
    }
  }
  if (PASEO_JSON_BUCKETS.has(input.dir)) {
    try {
      const parsed = JSON.parse(input.rawBytes.toString("utf8")) as unknown;
      const scheduleId =
        input.dir === "schedules" &&
        typeof parsed === "object" &&
        parsed !== null &&
        typeof (parsed as { id?: unknown }).id === "string"
          ? (parsed as { id: string }).id
          : undefined;
      return { ok: true, payload: input.rawBytes, remappedCount: 0, scheduleId };
    } catch {
      input.result.filesSkipped += 1;
      input.result.conflictsCount = (input.result.conflictsCount ?? 0) + 1;
      recordCapped(input.conflictPaths, `${input.relPath}: invalid Dev JSON`);
      return { ok: false };
    }
  }
  return { ok: true, payload: input.rawBytes, remappedCount: 0 };
}

async function migratePaseoBucket(input: {
  devPaseoHome: string;
  devSession: DirFdSession;
  hostSession: DirFdSession;
  backupSession: DirFdSession;
  backupHostPreMergeSession: DirFdSession;
  dir: (typeof PASEO_MIGRATE_DIRS)[number];
  projectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
  alreadyMigratedHostAgentIds: ReadonlySet<string>;
  staged: StagedRegistryImportState;
  result: DevMigrationResult;
  conflictPaths: string[];
  unreadablePaths: string[];
  manifest: DevMigrationManifestEntry[];
  digestEntries: string[];
}): Promise<void> {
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
  input.result.symlinksRejected += walk.symlinksSkipped;
  input.result.unreadableEntries = (input.result.unreadableEntries ?? 0) + walk.unreadableEntries;
  for (const p of walk.unreadablePaths) recordCapped(input.unreadablePaths, p);

  for (const file of walk.files) {
    let rawBytes: Buffer;
    try {
      rawBytes = await input.devSession.read(file.relPath);
    } catch (err) {
      if (err instanceof DirFdHelperFatalError) throw err;
      input.result.unreadableEntries = (input.result.unreadableEntries ?? 0) + 1;
      recordCapped(input.unreadablePaths, file.relPath);
      continue;
    }

    const sourceSha256 = sha256Buffer(rawBytes);
    input.digestEntries.push(`paseo:${file.relPath}:${sourceSha256}`);
    await input.backupSession.write(file.relPath, rawBytes);

    if (input.dir === "projects" && MERGEABLE_PROJECT_REGISTRIES.has(file.relPath)) {
      await stageProjectRegistryFile({
        relPath: file.relPath,
        rawBytes,
        sourceSha256,
        hostSession: input.hostSession,
        backupHostPreMergeSession: input.backupHostPreMergeSession,
        projectsRoot: input.projectsRoot,
        devServerId: input.devServerId,
        hostServerId: input.hostServerId,
        staged: input.staged,
        result: input.result,
        conflictPaths: input.conflictPaths,
        manifest: input.manifest,
      });
      continue;
    }

    const isAgentJson = input.dir === "agents" && file.relPath.endsWith(".json");
    const prepared = preparePaseoPayload({
      dir: input.dir,
      relPath: file.relPath,
      rawBytes,
      projectsRoot: input.projectsRoot,
      result: input.result,
      conflictPaths: input.conflictPaths,
    });
    if (!prepared.ok) continue;

    const hostSha256 = sha256Buffer(prepared.payload);
    // If this Dev conversation was already migrated to Host earlier (even if Host renamed,
    // archived, continued, or moved it to another cwd directory), treat Host as authoritative.
    const outcome =
      isAgentJson && prepared.agentId && input.alreadyMigratedHostAgentIds.has(prepared.agentId)
        ? "identical"
        : await input.hostSession.write(file.relPath, prepared.payload);
    recordPaseoWriteOutcome({
      dir: input.dir,
      relPath: file.relPath,
      isAgentJson,
      agentId: prepared.agentId,
      scheduleId: prepared.scheduleId,
      sourceSha256,
      hostSha256,
      bytesWritten: prepared.payload.length,
      remappedCount: prepared.remappedCount,
      outcome,
      result: input.result,
      conflictPaths: input.conflictPaths,
      manifest: input.manifest,
    });
  }
}

async function migrateProviderTranscripts(input: {
  devHome: string;
  devHomeSession: DirFdSession;
  hostOsSession: DirFdSession;
  backupProviderSession: DirFdSession;
  result: DevMigrationResult;
  conflictPaths: string[];
  unreadablePaths: string[];
  manifest: DevMigrationManifestEntry[];
  digestEntries: string[];
}): Promise<void> {
  for (const relDir of PROVIDER_TRANSCRIPT_DIRS) {
    const normalizedRel = relDir.split(path.sep).join("/");
    const walk = await walkInertFilesNoFollow(
      path.join(input.devHome, relDir),
      normalizedRel,
      (fileRel) => fileRel.endsWith(".jsonl"),
    );
    input.result.symlinksRejected += walk.symlinksSkipped;
    input.result.unreadableEntries = (input.result.unreadableEntries ?? 0) + walk.unreadableEntries;
    for (const p of walk.unreadablePaths) recordCapped(input.unreadablePaths, p);
    for (const file of walk.files) {
      let rawBytes: Buffer;
      try {
        rawBytes = await input.devHomeSession.read(file.relPath);
      } catch (err) {
        if (err instanceof DirFdHelperFatalError) throw err;
        input.result.unreadableEntries = (input.result.unreadableEntries ?? 0) + 1;
        recordCapped(input.unreadablePaths, file.relPath);
        continue;
      }
      const sourceSha256 = sha256Buffer(rawBytes);
      input.digestEntries.push(`provider:${file.relPath}:${sourceSha256}`);
      await input.backupProviderSession.write(file.relPath, rawBytes);
      const outcome = await input.hostOsSession.write(file.relPath, rawBytes);
      if (outcome === "copied") {
        input.result.filesCopied += 1;
        input.result.providerFilesMigrated += 1;
        input.result.bytesCopied += rawBytes.length;
        input.manifest.push({
          scope: "provider",
          relPath: file.relPath,
          sourceSha256,
          hostSha256: sourceSha256,
          backupSubdir: "provider-home",
        });
      } else if (outcome === "identical") {
        input.result.filesSkipped += 1;
        input.manifest.push({
          scope: "provider",
          relPath: file.relPath,
          sourceSha256,
          hostSha256: sourceSha256,
          backupSubdir: "provider-home",
        });
      } else {
        input.result.filesSkipped += 1;
        input.result.conflictsCount = (input.result.conflictsCount ?? 0) + 1;
        recordCapped(input.conflictPaths, file.relPath);
      }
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
    workspaces: input.staged.workspaces,
    labels: input.staged.labels,
  };
  const bytes = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
  let existingSha: string | undefined;
  try {
    const existing = await input.hostSession.read(relPath);
    existingSha = sha256Buffer(existing);
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    existingSha = undefined;
  }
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

export async function migrateLegacyDevData(input: {
  source: DevMigrationSource;
  hostPaseoHome: string;
  hostOsHome?: string;
  stateDir: string;
  backupBaseDir: string;
  hostProjectsRoot?: string;
  devServerId?: string;
  hostServerId?: string;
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
  const conflictPaths: string[] = [];
  const unreadablePaths: string[] = [];
  const manifest: DevMigrationManifestEntry[] = [];
  const digestEntries: string[] = [];
  const result: DevMigrationResult = {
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
    unremappedPathsCount: 0,
    projectsMatchedExisting: 0,
    workspacesSkippedExisting: 0,
    workspacesDuplicateCwd: 0,
    labelsSkippedExisting: 0,
    systemEntriesSkipped: 0,
    registryImportPending: false,
  };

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

  try {
    devSession = await openDirFdSession(input.source.devPaseoHome);
    hostSession = await openDirFdSession(input.hostPaseoHome, { createRoot: true });
    backupPaseoSession = await openDirFdSession(path.join(backupDir, "paseo"), {
      createRoot: true,
    });
    backupHostPreMergeSession = await openDirFdSession(
      path.join(backupDir, "host-pre-merge", "paseo"),
      { createRoot: true },
    );
    if (shouldMigrateProviders) {
      devHomeSession = await openDirFdSession(input.source.devHome!);
      hostOsSession = await openDirFdSession(hostOsHome, { createRoot: true });
      backupProviderSession = await openDirFdSession(path.join(backupDir, "provider-home"), {
        createRoot: true,
      });
    }

    const hostAgents = await scanHostAgentIds(input.hostPaseoHome, hostSession);

    for (const dir of PASEO_MIGRATE_DIRS) {
      await migratePaseoBucket({
        devPaseoHome: input.source.devPaseoHome,
        devSession,
        hostSession,
        backupSession: backupPaseoSession,
        backupHostPreMergeSession,
        dir,
        projectsRoot,
        devServerId: input.devServerId,
        hostServerId: input.hostServerId,
        alreadyMigratedHostAgentIds: hostAgents.migratedIds,
        staged,
        result,
        conflictPaths,
        unreadablePaths,
        manifest,
        digestEntries,
      });
    }

    if (
      shouldMigrateProviders &&
      input.source.devHome &&
      devHomeSession &&
      hostOsSession &&
      backupProviderSession
    ) {
      await migrateProviderTranscripts({
        devHome: input.source.devHome,
        devHomeSession,
        hostOsSession,
        backupProviderSession,
        result,
        conflictPaths,
        unreadablePaths,
        manifest,
        digestEntries,
      });
    }

    digestEntries.sort();
    result.sourceDigest = createHash("sha256")
      .update(JSON.stringify({ entries: digestEntries, unreadable: unreadablePaths }))
      .digest("hex");

    const hasNewRegistries =
      staged.projects.length + staged.workspaces.length + staged.labels.length > 0;
    if (hasNewRegistries && (result.conflictsCount ?? 0) === 0) {
      const stagedWrite = await writeStagedRegistryImportFile({
        hostSession,
        staged,
        sourceDigest: result.sourceDigest,
      });
      stagedImportId = stagedWrite.importId;
      result.filesCopied += 1;
      result.bytesCopied += stagedWrite.bytesWritten;
      result.registryImportPending = true;
    }
  } finally {
    await closeSessions([
      devSession,
      hostSession,
      backupPaseoSession,
      backupHostPreMergeSession,
      devHomeSession,
      hostOsSession,
      backupProviderSession,
    ]);
  }

  const receiptPath = path.join(input.stateDir, "dev-migration-receipt.json");
  const tempReceipt = `${receiptPath}.${randomUUID()}`;
  const receipt: StoredDevMigrationReceipt = {
    version: 1,
    migratedAt: new Date().toISOString(),
    sourceKind: input.source.kind,
    sourceDigest: result.sourceDigest,
    backupDir,
    hostProjectsRoot: projectsRoot ?? null,
    ...(stagedImportId ? { stagedImportId } : {}),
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

function isValidManifestEntry(entry: unknown): entry is DevMigrationManifestEntry {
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

async function verifyHostAgentEntry(
  entry: DevMigrationManifestEntry,
  hostBytes: Buffer | undefined,
  getHostAgentIds: () => Promise<Set<string>>,
): Promise<void> {
  if (hostBytes) {
    try {
      const parsed = parseStoredAgentRecord(JSON.parse(hostBytes.toString("utf8")) as unknown);
      if (!entry.agentId || parsed.id === entry.agentId) return;
    } catch {
      // Fall through to full Host agents scan in case AgentStorage moved the valid record
    }
  }
  if (entry.agentId && (await getHostAgentIds()).has(entry.agentId)) return;
  throw new DevEnvironmentConflict(
    `Migrated Host content mismatch for ${entry.relPath}; re-run migration before destructive cutover.`,
  );
}

function verifyHostJsonPayload(
  entry: DevMigrationManifestEntry,
  hostBytes: Buffer,
  bucket: string,
) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(hostBytes.toString("utf8"));
  } catch {
    throw new DevEnvironmentConflict(
      `Migrated Host content mismatch for ${entry.relPath}; re-run migration before destructive cutover.`,
    );
  }
  if (bucket !== "schedules") return;
  const obj = parsed as { id?: unknown } | null;
  if (!obj || typeof obj !== "object" || (entry.scheduleId && obj.id !== entry.scheduleId)) {
    throw new DevEnvironmentConflict(
      `Migrated Host content mismatch for ${entry.relPath}; re-run migration before destructive cutover.`,
    );
  }
}

async function verifyMutableHostCopy(input: {
  entry: DevMigrationManifestEntry;
  hostSession: DirFdSession;
  getHostAgentIds: () => Promise<Set<string>>;
}): Promise<void> {
  const { entry } = input;
  let hostBytes: Buffer | undefined;
  try {
    hostBytes = await input.hostSession.read(entry.relPath);
  } catch (err) {
    if (err instanceof DirFdHelperFatalError) throw err;
    hostBytes = undefined;
  }
  if (hostBytes && sha256Buffer(hostBytes) === entry.hostSha256) return;

  if (entry.scope === "paseo" && entry.relPath.startsWith("agents/")) {
    await verifyHostAgentEntry(entry, hostBytes, input.getHostAgentIds);
    return;
  }
  if (!hostBytes) {
    throw new DevEnvironmentConflict(
      `Migrated Host content is missing or unreadable for ${entry.relPath}; re-run migration before destructive cutover.`,
    );
  }
  const bucket = entry.relPath.split("/")[0] ?? "";
  if (entry.scope === "paseo" && PASEO_JSON_BUCKETS.has(bucket)) {
    verifyHostJsonPayload(entry, hostBytes, bucket);
    return;
  }
  if (hostBytes.length > 0 || entry.hostSha256 === EMPTY_SHA256) return;
  throw new DevEnvironmentConflict(
    `Migrated Host content mismatch for ${entry.relPath}; re-run migration before destructive cutover.`,
  );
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
  let backupBytes: Buffer;
  try {
    backupBytes = await (await getSession(backupRoot)).read(entry.relPath);
  } catch {
    throw new DevEnvironmentConflict(
      `Pre-migration backup is missing or unreadable for ${entry.relPath}; re-run migration before destructive cutover.`,
    );
  }
  if (sha256Buffer(backupBytes) !== entry.sourceSha256) {
    throw new DevEnvironmentConflict(
      `Pre-migration backup content mismatch for ${entry.relPath}; re-run migration before destructive cutover.`,
    );
  }
  if (entry.verification === "registry-import" || entry.verification === "registry-containment") {
    return;
  }
  const hostRoot = entry.scope === "paseo" ? hostPaseoHome : hostOsHome;
  await verifyMutableHostCopy({
    entry,
    hostSession: await getSession(hostRoot),
    getHostAgentIds,
  });
}

async function readAndParseMigrationReceipt(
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

async function assertRegistryImportApplied(input: {
  hostPaseoHome: string;
  stagedImportId?: string;
  expectedSourceDigest: string;
}): Promise<void> {
  const importStatus = await readDevRegistryImportStatus(input.hostPaseoHome);
  if (importStatus.pendingFileExists) {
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
  if (input.expectedFileCount > 0 && receipt.manifest.length < input.expectedFileCount) {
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
    cachedHostAgentIds = (await scanHostAgentIds(input.hostPaseoHome, hostSession)).allIds;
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
    await closeSessions(Array.from(sessions.values()));
  }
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
