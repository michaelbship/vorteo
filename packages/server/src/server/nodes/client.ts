import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import type { Duplex } from "node:stream";
import tls, { type PeerCertificate } from "node:tls";
import type { HostNodeIdentity } from "./identity.js";
import type { WireAuditReceipt } from "./witness.js";

const CHUNK_BYTES = 4 * 1024 * 1024;

export interface NodeWireStatus {
  nodeId: string;
  name: string;
  version: string;
  channel: string;
  wireVersion: number;
  fingerprint: string;
  profile: "full-user" | "scoped-user" | "multi-tenant-system";
  auditMode: "strict" | "buffered";
  os: string;
  arch: string;
  hostname: string;
  capabilities: string[];
  allowedRoots?: string[];
  defaultRoot?: string;
  toolchains?: Record<string, string>;
  telemetry: {
    cpuCores: number;
    load1: number;
    load5: number;
    totalMemoryMiB: number;
    freeMemoryMiB: number;
    reservedMemoryMiB: number;
    availableMemoryMiB: number;
    diskFreeBytes: number;
    gpuDescription?: string;
    pressure: "green" | "degraded" | "critical";
    ladderRung: number;
    activeJobs: number;
    queuedJobs: number;
  };
  fairShare?: {
    tenant: string;
    shareFraction: number;
    decayedUsage: number;
    activeJobs: number;
    queuedJobs: number;
    borrowedJobs: number;
    pausedJobs: number;
  };
  auditHeadSeq: number;
  auditHeadId?: string;
  draining: boolean;
  tailscaleKey?: {
    dnsName?: string;
    expiresAt?: number;
    expiringInSeconds?: number;
    warning?: string;
  };
  observedAt: number;
}

export interface NodeTargetConfig {
  endpoint: string;
  expectedFingerprint: string;
}

function toPayloadBuffer(body?: Buffer | string): Buffer | undefined {
  if (body === undefined) return undefined;
  return typeof body === "string" ? Buffer.from(body, "utf8") : body;
}

export function parseNodeTarget(endpoint: string): { host: string; port: number } {
  const cleaned = endpoint
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "");
  if (!cleaned) {
    throw new Error("Node endpoint cannot be empty");
  }
  let parsed: URL;
  try {
    parsed = new URL(`https://${cleaned}`);
  } catch {
    throw new Error(`Invalid node endpoint: ${endpoint}`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!host) {
    throw new Error(`Invalid node endpoint host: ${endpoint}`);
  }
  let port = 9443;
  if (parsed.port) {
    port = Number(parsed.port);
  } else if (cleaned.endsWith(":443")) {
    port = 443;
  }
  return { host, port };
}

export function verifyPinnedPeerCertificate(
  cert: PeerCertificate | undefined,
  expectedFingerprint: string,
  nowMs = Date.now(),
): Error | undefined {
  if (!cert?.raw || cert.raw.length === 0) {
    return new Error("Missing peer TLS certificate from node");
  }
  const actualHex = createHash("sha256").update(cert.raw).digest("hex");
  const expectedHex = expectedFingerprint.trim().toLowerCase();
  const actualBuf = Buffer.from(actualHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return new Error(
      `Pinned node certificate mismatch (expected ${expectedHex.slice(0, 12)}, got ${actualHex.slice(0, 12)})`,
    );
  }
  const validFrom = Date.parse(cert.valid_from ?? "");
  const validTo = Date.parse(cert.valid_to ?? "");
  if (!Number.isFinite(validFrom) || !Number.isFinite(validTo)) {
    return new Error("Peer TLS certificate has invalid validity dates");
  }
  if (nowMs < validFrom || nowMs > validTo) {
    return new Error(
      `Pinned node certificate is expired or not yet valid (valid_from=${cert.valid_from}, valid_to=${cert.valid_to})`,
    );
  }
  return undefined;
}

class PinnedNodeAgent extends https.Agent {
  constructor(
    private readonly hostIdentity: HostNodeIdentity,
    private readonly targetHost: string,
    private readonly targetPort: number,
    private readonly expectedFingerprint: string,
    private readonly timeoutMs: number,
  ) {
    super({ keepAlive: false });
  }

  override createConnection(
    _options: https.RequestOptions,
    callback?: (err: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    const socket = tls.connect({
      host: this.targetHost,
      port: this.targetPort,
      cert: this.hostIdentity.certPem,
      key: this.hostIdentity.keyPem,
      minVersion: "TLSv1.3",
      servername: "vorteo-node",
      // Node certs are self-signed; pinned SHA-256 fingerprint + validity dates are enforced
      // synchronously before any HTTP request bytes are handed to the socket.
      rejectUnauthorized: false,
      checkServerIdentity: (_host, cert) =>
        verifyPinnedPeerCertificate(cert, this.expectedFingerprint),
    });

    if (!callback) {
      socket.destroy(new Error("PinnedNodeAgent requires async createConnection callback"));
      return socket;
    }

    let settled = false;
    const settle = (err: Error | null, stream?: Duplex) => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      callback(err, stream ?? socket);
    };

    socket.setTimeout(this.timeoutMs, () => {
      const err = new Error("Node TLS handshake timed out");
      socket.destroy(err);
      settle(err);
    });
    socket.once("error", (err) => settle(err));
    socket.once("close", () => {
      if (!settled) {
        settle(new Error("TLS connection closed before peer certificate verification"));
      }
    });
    socket.once("secureConnect", () => {
      const verifyErr = verifyPinnedPeerCertificate(
        socket.getPeerCertificate(false),
        this.expectedFingerprint,
      );
      if (verifyErr) {
        socket.destroy();
        settle(verifyErr);
        return;
      }
      settle(null, socket);
    });
    return undefined;
  }
}

async function assertDestinationAbsent(localPath: string): Promise<void> {
  try {
    await lstat(localPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return;
    }
    throw err;
  }
  throw new Error(`Destination file already exists and overwrite is false: ${localPath}`);
}

function isSameOrWithinDir(candidatePath: string, rootPath: string): boolean {
  const normRoot = path.resolve(rootPath);
  const normCandidate = path.resolve(candidatePath);
  if (normCandidate === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normCandidate.startsWith(prefix);
}

function computeRelativeSegmentsInRoot(
  localPath: string,
  authorizedRoot: string,
  realRoot: string,
): string[] {
  const resolvedRoot = path.resolve(authorizedRoot);
  const resolvedLocal = path.isAbsolute(localPath)
    ? path.resolve(localPath)
    : path.resolve(realRoot, localPath);
  let rel: string;
  if (isSameOrWithinDir(resolvedLocal, realRoot)) {
    rel = path.relative(realRoot, resolvedLocal);
  } else if (isSameOrWithinDir(resolvedLocal, resolvedRoot)) {
    rel = path.relative(resolvedRoot, resolvedLocal);
  } else {
    throw new Error(
      `Host transfer refused: path "${localPath}" is outside the authorized workspace root`,
    );
  }
  const segments = rel.split(path.sep).filter((seg) => seg.length > 0 && seg !== ".");
  if (segments.length === 0 || segments.includes("..")) {
    throw new Error(
      `Host transfer refused: path "${localPath}" is outside the authorized workspace root`,
    );
  }
  return segments;
}

async function walkParentDirsNoSymlink(
  realRoot: string,
  parentSegments: readonly string[],
  mode: "require-existing" | "allow-missing-tail" | "create-missing",
): Promise<{ dirPath: string; exists: boolean }> {
  let cur = realRoot;
  for (const seg of parentSegments) {
    const next = path.join(cur, seg);
    let st: Awaited<ReturnType<typeof lstat>> | null = null;
    try {
      st = await lstat(next);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
      if (mode === "allow-missing-tail") {
        const rest = parentSegments.slice(parentSegments.indexOf(seg));
        return { dirPath: path.join(cur, ...rest), exists: false };
      }
      if (mode === "require-existing") {
        throw err;
      }
      await mkdir(next, { mode: 0o755 });
      st = await lstat(next);
    }
    if (st.isSymbolicLink()) {
      throw new Error(`Host transfer refused: parent directory traverses a symbolic link: ${next}`);
    }
    if (!st.isDirectory()) {
      throw new Error(`Host transfer refused: parent path component is not a directory: ${next}`);
    }
    cur = next;
  }
  const verifiedParent = await realpath(cur);
  if (!isSameOrWithinDir(verifiedParent, realRoot)) {
    throw new Error("Host transfer refused: parent directory escaped authorized workspace root");
  }
  return { dirPath: cur, exists: true };
}

/**
 * Resolves a transfer path step-by-step inside `authorizedRoot` without dereferencing the
 * final path component, rejecting any intermediate symlink traversal.
 */
export async function resolveTransferPathInRoot(
  localPath: string,
  authorizedRoot: string,
  mode: "require-existing" | "allow-missing-tail" | "create-missing",
): Promise<{ finalPath: string; parentExists: boolean }> {
  const realRoot = await realpath(authorizedRoot);
  const segments = computeRelativeSegmentsInRoot(localPath, authorizedRoot, realRoot);
  const parentSegments = segments.slice(0, -1);
  const finalName = segments[segments.length - 1]!;
  const parent = await walkParentDirsNoSymlink(realRoot, parentSegments, mode);
  return {
    finalPath: path.join(parent.dirPath, finalName),
    parentExists: parent.exists,
  };
}

async function assertTargetNotSymlink(localPath: string): Promise<void> {
  try {
    const st = await lstat(localPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Host transfer refused: destination is a symbolic link: ${localPath}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return;
    }
    throw err;
  }
}

export async function commitPulledFile(
  tmpPath: string,
  localPath: string,
  allowOverwrite: boolean,
  authorizedRoot?: string,
  linkFn: typeof link = link,
): Promise<string> {
  let finalPath = localPath;
  if (authorizedRoot) {
    const resolved = await resolveTransferPathInRoot(localPath, authorizedRoot, "require-existing");
    finalPath = resolved.finalPath;
  }
  await assertTargetNotSymlink(finalPath);
  if (allowOverwrite) {
    await rename(tmpPath, finalPath);
    return finalPath;
  }
  try {
    await linkFn(tmpPath, finalPath);
    await unlink(tmpPath);
    return finalPath;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EEXIST") {
      throw new Error(`Destination file already exists and overwrite is false: ${finalPath}`, {
        cause: err,
      });
    }
    throw new Error(
      `Host transfer refused: atomic no-replace commit is unavailable (${code ?? "unknown error"})`,
      { cause: err },
    );
  }
}

export class NodeMtlsClient {
  constructor(private readonly hostIdentity: HostNodeIdentity) {}

  async requestRaw(
    target: NodeTargetConfig,
    method: string,
    urlPath: string,
    body?: Buffer | string,
    contentType = "application/json",
    timeoutMs = 60_000,
  ): Promise<{ status: number; body: Buffer }> {
    const { host, port } = parseNodeTarget(target.endpoint);
    const payload = toPayloadBuffer(body);
    const agent = new PinnedNodeAgent(
      this.hostIdentity,
      host,
      port,
      target.expectedFingerprint,
      timeoutMs,
    );

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err: Error | null, value?: { status: number; body: Buffer }) => {
        if (settled) return;
        settled = true;
        agent.destroy();
        if (err) {
          reject(err);
        } else {
          resolve(value!);
        }
      };

      const req = https.request(
        {
          host,
          port,
          method,
          path: urlPath,
          agent,
          timeout: timeoutMs,
          headers: payload
            ? {
                "Content-Type": contentType,
                "Content-Length": String(payload.length),
              }
            : undefined,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("error", (err) => finish(err));
          res.on("end", () => {
            finish(null, { status: res.statusCode ?? 0, body: Buffer.concat(chunks) });
          });
        },
      );
      req.on("timeout", () => {
        req.destroy(new Error(`Node request timed out (${method} ${urlPath})`));
      });
      req.on("error", (err) => finish(err));
      if (payload) req.write(payload);
      req.end();
    });
  }

  async requestJson<T>(
    target: NodeTargetConfig,
    method: string,
    urlPath: string,
    body?: unknown,
    timeoutMs = 60_000,
  ): Promise<T> {
    const res = await this.requestRaw(
      target,
      method,
      urlPath,
      body !== undefined ? JSON.stringify(body) : undefined,
      "application/json",
      timeoutMs,
    );
    const text = res.body.toString("utf8");
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { error: text };
    }
    if (res.status < 200 || res.status >= 300) {
      const msg =
        typeof parsed === "object" && parsed && "error" in parsed
          ? String((parsed as { error: unknown }).error)
          : `Node returned HTTP ${res.status}`;
      throw new Error(msg);
    }
    return parsed as T;
  }

  getStatus(target: NodeTargetConfig): Promise<NodeWireStatus> {
    return this.requestJson<NodeWireStatus>(target, "GET", "/v1/status", undefined, 10_000);
  }

  fetchAuditEvents(
    target: NodeTargetConfig,
    afterSeq: number,
    limit = 200,
  ): Promise<{ headSeq: number; headId: string; events: WireAuditReceipt[] }> {
    return this.requestJson(
      target,
      "GET",
      `/v1/audit/events?after=${afterSeq}&limit=${limit}`,
      undefined,
      15_000,
    );
  }

  setDrain(target: NodeTargetConfig, draining: boolean): Promise<unknown> {
    return this.requestJson(target, "POST", "/v1/drain", { draining }, 10_000);
  }

  async pushFile(
    target: NodeTargetConfig,
    localPath: string,
    remotePath: string,
    attribution: Record<string, string | undefined>,
    options?: { overwrite?: boolean; transferId?: string; authorizedRoot?: string },
  ): Promise<{ transferId: string; bytes: number; sha256: string; path: string }> {
    const effectivePath = options?.authorizedRoot
      ? (await resolveTransferPathInRoot(localPath, options.authorizedRoot, "require-existing"))
          .finalPath
      : localPath;
    const fd = await openRegularSourceNoFollow(effectivePath);
    try {
      const st = await fd.stat();
      const expectedSha256 = await hashOpenHandle(fd, st.size);
      const init = await this.requestJson<{
        transferId: string;
        receivedBytes: number;
        state: string;
      }>(target, "POST", "/v1/transfer/init", {
        attribution,
        transferId: options?.transferId,
        direction: "push",
        path: remotePath,
        totalBytes: st.size,
        expectedSha256,
        overwrite: options?.overwrite ?? true,
      });

      let offset = init.receivedBytes ?? 0;
      while (offset < st.size) {
        const end = Math.min(st.size, offset + CHUNK_BYTES);
        const chunk = await readHandleSlice(fd, offset, end - offset);
        const r = await this.requestRaw(
          target,
          "PUT",
          `/v1/transfer/${encodeURIComponent(init.transferId)}/chunk?offset=${offset}`,
          chunk,
          "application/octet-stream",
          120_000,
        );
        if (r.status < 200 || r.status >= 300) {
          throw new Error(`Transfer push chunk failed (${r.status}): ${r.body.toString("utf8")}`);
        }
        offset = end;
      }

      const done = await this.requestJson<{
        transferId: string;
        totalBytes: number;
        sha256: string;
        path: string;
      }>(
        target,
        "POST",
        `/v1/transfer/${encodeURIComponent(init.transferId)}/complete`,
        undefined,
        120_000,
      );
      return {
        transferId: done.transferId,
        bytes: done.totalBytes,
        sha256: done.sha256,
        path: done.path,
      };
    } finally {
      await fd.close();
    }
  }

  async pullFile(
    target: NodeTargetConfig,
    remotePath: string,
    localPath: string,
    attribution: Record<string, string | undefined>,
    options?: { overwrite?: boolean; authorizedRoot?: string },
  ): Promise<{ transferId: string; bytes: number; sha256: string; localPath: string }> {
    const allowOverwrite = options?.overwrite ?? true;
    let preflightPath = localPath;
    if (options?.authorizedRoot) {
      const preflight = await resolveTransferPathInRoot(
        localPath,
        options.authorizedRoot,
        "allow-missing-tail",
      );
      preflightPath = preflight.finalPath;
      if (preflight.parentExists) {
        await assertTargetNotSymlink(preflightPath);
        if (!allowOverwrite) {
          await assertDestinationAbsent(preflightPath);
        }
      }
    } else {
      await assertTargetNotSymlink(preflightPath);
      if (!allowOverwrite) {
        await assertDestinationAbsent(preflightPath);
      }
    }

    const init = await this.requestJson<{
      transferId: string;
      totalBytes: number;
      sha256: string;
    }>(target, "POST", "/v1/transfer/init", {
      attribution,
      direction: "pull",
      path: remotePath,
    });

    let effectivePath = preflightPath;
    if (options?.authorizedRoot) {
      const created = await resolveTransferPathInRoot(
        localPath,
        options.authorizedRoot,
        "create-missing",
      );
      effectivePath = created.finalPath;
    } else {
      await mkdir(path.dirname(effectivePath), { recursive: true });
    }
    await assertTargetNotSymlink(effectivePath);
    if (!allowOverwrite) {
      await assertDestinationAbsent(effectivePath);
    }

    const tmpPath = `${effectivePath}.vorteo-part-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const hash = createHash("sha256");
    const outFd = await open(
      tmpPath,
      fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | fsConstants.O_NOFOLLOW,
      0o644,
    );

    try {
      let offset = 0;
      while (offset < init.totalBytes) {
        const len = Math.min(CHUNK_BYTES, init.totalBytes - offset);
        const res = await this.requestRaw(
          target,
          "GET",
          `/v1/transfer/${encodeURIComponent(init.transferId)}/chunk?offset=${offset}&length=${len}`,
          undefined,
          "application/octet-stream",
          120_000,
        );
        if (res.status < 200 || res.status >= 300) {
          throw new Error(
            `Transfer pull chunk failed (${res.status}): ${res.body.toString("utf8")}`,
          );
        }
        hash.update(res.body);
        await writeFullBuffer(outFd, res.body);
        offset += res.body.length;
        if (res.body.length === 0) break;
      }
      await outFd.sync();
      await outFd.close();
      const actualSha = hash.digest("hex");
      if (init.sha256 && actualSha !== init.sha256) {
        throw new Error(`Pulled file SHA-256 mismatch (expected ${init.sha256}, got ${actualSha})`);
      }
      const committedPath = await commitPulledFile(
        tmpPath,
        effectivePath,
        allowOverwrite,
        options?.authorizedRoot,
      );
      return {
        transferId: init.transferId,
        bytes: init.totalBytes,
        sha256: actualSha,
        localPath: path.resolve(committedPath),
      };
    } catch (err) {
      await outFd.close().catch(() => {});
      await unlink(tmpPath).catch(() => {});
      throw err;
    }
  }
}

async function openRegularSourceNoFollow(filePath: string): Promise<FileHandle> {
  let fd: FileHandle;
  try {
    fd = await open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ELOOP") {
      throw new Error(`Host transfer refused: source is a symbolic link: ${filePath}`, {
        cause: err,
      });
    }
    throw err;
  }
  const st = await fd.stat();
  if (!st.isFile()) {
    await fd.close();
    throw new Error(`Host transfer refused: source is not a regular file: ${filePath}`);
  }
  return fd;
}

async function hashOpenHandle(fd: FileHandle, totalBytes: number): Promise<string> {
  const h = createHash("sha256");
  const buf = Buffer.allocUnsafe(Math.min(Math.max(totalBytes, 1), 256 * 1024));
  let offset = 0;
  while (offset < totalBytes) {
    const toRead = Math.min(buf.length, totalBytes - offset);
    const { bytesRead } = await fd.read(buf, 0, toRead, offset);
    if (bytesRead === 0) break;
    h.update(buf.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return h.digest("hex");
}

async function readHandleSlice(fd: FileHandle, offset: number, length: number): Promise<Buffer> {
  const out = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await fd.read(out, filled, length - filled, offset + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return filled === length ? out : out.subarray(0, filled);
}

async function writeFullBuffer(fd: FileHandle, buf: Buffer): Promise<void> {
  let written = 0;
  while (written < buf.length) {
    const res = await fd.write(buf, written, buf.length - written);
    written += res.bytesWritten;
  }
}
