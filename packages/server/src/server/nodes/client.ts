import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, stat, unlink } from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import type { TLSSocket } from "node:tls";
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

function writeChunkToStream(out: ReturnType<typeof createWriteStream>, buf: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    out.write(buf, (err) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

function endStream(out: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolve, reject) => {
    out.end((err?: Error | null) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

export class NodeMtlsClient {
  constructor(private readonly hostIdentity: HostNodeIdentity) {}

  private parseTarget(endpoint: string): { host: string; port: number } {
    const cleaned = endpoint.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    const idx = cleaned.lastIndexOf(":");
    if (idx > 0) {
      return { host: cleaned.slice(0, idx), port: Number(cleaned.slice(idx + 1)) || 9443 };
    }
    return { host: cleaned, port: 9443 };
  }

  async requestRaw(
    target: NodeTargetConfig,
    method: string,
    urlPath: string,
    body?: Buffer | string,
    contentType = "application/json",
    timeoutMs = 60_000,
  ): Promise<{ status: number; body: Buffer }> {
    const { host, port } = this.parseTarget(target.endpoint);
    const payload = toPayloadBuffer(body);

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          host,
          port,
          method,
          path: urlPath,
          cert: this.hostIdentity.certPem,
          key: this.hostIdentity.keyPem,
          minVersion: "TLSv1.3",
          servername: "vorteo-node",
          rejectUnauthorized: false,
          checkServerIdentity: () => undefined,
          timeout: timeoutMs,
          headers: payload
            ? {
                "Content-Type": contentType,
                "Content-Length": String(payload.length),
              }
            : undefined,
        },
        (res) => {
          const sock = res.socket as TLSSocket;
          const peerCert = sock.getPeerCertificate(false);
          if (!peerCert?.raw) {
            req.destroy();
            reject(new Error("Missing peer TLS certificate from node"));
            return;
          }
          const fp = createHash("sha256").update(peerCert.raw).digest("hex");
          if (fp !== target.expectedFingerprint) {
            req.destroy();
            reject(
              new Error(
                `Pinned node certificate mismatch (expected ${target.expectedFingerprint.slice(0, 12)}, got ${fp.slice(0, 12)})`,
              ),
            );
            return;
          }
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) });
          });
        },
      );
      req.on("timeout", () => {
        req.destroy(new Error(`Node request timed out (${method} ${urlPath})`));
      });
      req.on("error", reject);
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
    options?: { overwrite?: boolean; transferId?: string },
  ): Promise<{ transferId: string; bytes: number; sha256: string; path: string }> {
    const st = await stat(localPath);
    const expectedSha256 = await hashLocalFile(localPath);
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
      const chunk = await readSlice(localPath, offset, end - offset);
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
  }

  async pullFile(
    target: NodeTargetConfig,
    remotePath: string,
    localPath: string,
    attribution: Record<string, string | undefined>,
  ): Promise<{ transferId: string; bytes: number; sha256: string; localPath: string }> {
    const init = await this.requestJson<{
      transferId: string;
      totalBytes: number;
      sha256: string;
    }>(target, "POST", "/v1/transfer/init", {
      attribution,
      direction: "pull",
      path: remotePath,
    });

    const tmpPath = `${localPath}.vorteo-part-${Date.now()}`;
    const hash = createHash("sha256");
    const out = createWriteStream(tmpPath, { mode: 0o644 });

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
        await writeChunkToStream(out, res.body);
        offset += res.body.length;
        if (res.body.length === 0) break;
      }
      await endStream(out);
      const actualSha = hash.digest("hex");
      if (init.sha256 && actualSha !== init.sha256) {
        throw new Error(`Pulled file SHA-256 mismatch (expected ${init.sha256}, got ${actualSha})`);
      }
      await rename(tmpPath, localPath);
      return {
        transferId: init.transferId,
        bytes: init.totalBytes,
        sha256: actualSha,
        localPath: path.resolve(localPath),
      };
    } catch (err) {
      out.destroy();
      try {
        await unlink(tmpPath);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }
}

function hashLocalFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    const s = createReadStream(filePath);
    s.on("data", (chunk) => h.update(chunk));
    s.on("error", reject);
    s.on("end", () => resolve(h.digest("hex")));
  });
}

function readSlice(filePath: string, offset: number, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const s = createReadStream(filePath, { start: offset, end: offset + length - 1 });
    s.on("data", (c) => chunks.push(typeof c === "string" ? Buffer.from(c) : c));
    s.on("error", reject);
    s.on("end", () => resolve(Buffer.concat(chunks)));
  });
}
