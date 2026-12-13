import { createHash, createPublicKey, createVerify } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { NodeAuditEntry } from "@getpaseo/protocol/nodes";
import { atomicWritePrivateFile } from "./identity.js";

export interface WireAuditEvent {
  action: string;
  decision: string;
  reason?: string;
  hostId?: string;
  tenant?: string;
  workspaceId?: string;
  agentId?: string;
  threadId?: string;
  requestId?: string;
  jobId?: string;
  transferId?: string;
  path?: string;
  fileId?: string;
  executableHash?: string;
  commandSummary?: string;
  exitCode?: number;
  bytes?: number;
  sha256?: string;
  metadata?: Record<string, string>;
}

export interface WireAuditRecord {
  seq: number;
  prev: string;
  bootId: string;
  nodeId: string;
  nodeFp: string;
  ts: number;
  event: WireAuditEvent;
}

export interface WireAuditReceipt {
  record: WireAuditRecord;
  sig: string;
}

export interface WitnessHead {
  seq: number;
  id: string;
}

export function computeAuditReceiptId(rawReceiptJson: string): string {
  return createHash("sha256").update(Buffer.from(rawReceiptJson, "utf8")).digest("hex");
}

export function verifyWireAuditReceipt(
  receipt: WireAuditReceipt,
  nodeCertPem: string,
  rawRecordJson?: string,
): boolean {
  if (!receipt.record || receipt.record.seq <= 0 || !receipt.sig) return false;
  const recordStr = rawRecordJson ?? JSON.stringify(receipt.record);
  const pubKey = createPublicKey(nodeCertPem);
  const verifier = createVerify("SHA256");
  verifier.update(Buffer.from("vorteo-node-audit-v1\0", "utf8"));
  verifier.update(Buffer.from(recordStr, "utf8"));
  try {
    return verifier.verify(pubKey, Buffer.from(receipt.sig, "base64"));
  } catch {
    return false;
  }
}

function assignOptional<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined,
): void {
  if (value !== undefined) target[key] = value;
}

export function toNodeAuditEntry(rc: WireAuditReceipt): NodeAuditEntry {
  const { record } = rc;
  const ev = record.event;
  const entry: NodeAuditEntry = {
    seq: record.seq,
    prev: record.prev,
    bootId: record.bootId,
    nodeId: record.nodeId,
    nodeFp: record.nodeFp,
    ts: record.ts,
    action: ev.action,
    decision: ev.decision,
  };
  assignOptional(entry, "reason", ev.reason);
  assignOptional(entry, "tenant", ev.tenant);
  assignOptional(entry, "workspaceId", ev.workspaceId);
  assignOptional(entry, "agentId", ev.agentId);
  assignOptional(entry, "threadId", ev.threadId);
  assignOptional(entry, "jobId", ev.jobId);
  assignOptional(entry, "transferId", ev.transferId);
  assignOptional(entry, "path", ev.path);
  assignOptional(entry, "commandSummary", ev.commandSummary);
  assignOptional(entry, "exitCode", ev.exitCode);
  assignOptional(entry, "bytes", ev.bytes);
  assignOptional(entry, "sha256", ev.sha256);
  return entry;
}

export class NodeAuditWitness {
  private readonly dir: string;
  private readonly headCache = new Map<string, WitnessHead>();

  constructor(paseoHome: string) {
    this.dir = path.join(paseoHome, "node-audit");
  }

  private logPath(nodeId: string): string {
    return path.join(this.dir, `${sanitizeId(nodeId)}.jsonl`);
  }

  private headPath(nodeId: string): string {
    return path.join(this.dir, `${sanitizeId(nodeId)}.head.json`);
  }

  getCachedHead(nodeId: string): WitnessHead {
    return this.headCache.get(nodeId) ?? { seq: 0, id: "" };
  }

  async getHead(nodeId: string): Promise<WitnessHead> {
    const cached = this.headCache.get(nodeId);
    if (cached) return cached;
    try {
      const parsed = JSON.parse(await readFile(this.headPath(nodeId), "utf8")) as WitnessHead;
      this.headCache.set(nodeId, parsed);
      return parsed;
    } catch {
      return { seq: 0, id: "" };
    }
  }

  async ingestReceipts(
    nodeId: string,
    nodeCertPem: string,
    nodeFingerprint: string,
    receipts: WireAuditReceipt[],
  ): Promise<{ appended: number; head: WitnessHead }> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    let head = await this.getHead(nodeId);
    let appended = 0;

    for (const rc of receipts) {
      if (rc.record.seq <= head.seq) continue;
      if (rc.record.nodeFp !== nodeFingerprint) {
        throw new Error(`Audit receipt fingerprint mismatch for node ${nodeId}`);
      }
      if (rc.record.seq !== head.seq + 1) {
        throw new Error(
          `Audit sequence gap for node ${nodeId}: expected ${head.seq + 1}, got ${rc.record.seq}`,
        );
      }
      if (head.seq > 0 && rc.record.prev !== head.id) {
        throw new Error(`Audit hash chain broken at seq ${rc.record.seq} for node ${nodeId}`);
      }
      const canonical = JSON.stringify(rc);
      if (!verifyWireAuditReceipt(rc, nodeCertPem, JSON.stringify(rc.record))) {
        throw new Error(`Invalid ECDSA signature on audit receipt seq ${rc.record.seq}`);
      }
      const nextId = computeAuditReceiptId(canonical);
      await appendFile(this.logPath(nodeId), `${canonical}\n`, { mode: 0o600 });
      head = { seq: rc.record.seq, id: nextId };
      this.headCache.set(nodeId, head);
      await atomicWritePrivateFile(this.headPath(nodeId), `${JSON.stringify(head, null, 2)}\n`);
      appended++;
    }
    return { appended, head };
  }

  async verifyAndList(
    nodeId: string,
    nodeCertPem: string,
    limit = 100,
  ): Promise<{
    verified: boolean;
    headSeq: number;
    headId: string | null;
    entries: NodeAuditEntry[];
    error: string | null;
  }> {
    let raw: string;
    try {
      raw = await readFile(this.logPath(nodeId), "utf8");
    } catch {
      return { verified: true, headSeq: 0, headId: null, entries: [], error: null };
    }
    const lines = raw.split("\n").filter((l) => l.length > 0);
    let prevSeq = 0;
    let prevId = "";
    const all: NodeAuditEntry[] = [];

    const fail = (error: string) => ({
      verified: false,
      headSeq: prevSeq,
      headId: prevId || null,
      entries: all.slice(-limit).toReversed(),
      error,
    });

    for (const line of lines) {
      let rc: WireAuditReceipt;
      try {
        rc = JSON.parse(line) as WireAuditReceipt;
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      if (rc.record.seq !== prevSeq + 1 || (prevSeq > 0 && rc.record.prev !== prevId)) {
        return fail(`Broken chain at sequence ${rc.record.seq}`);
      }
      if (!verifyWireAuditReceipt(rc, nodeCertPem, JSON.stringify(rc.record))) {
        return fail(`Invalid signature at sequence ${rc.record.seq}`);
      }
      prevSeq = rc.record.seq;
      prevId = computeAuditReceiptId(line);
      all.push(toNodeAuditEntry(rc));
    }

    const savedHead = await this.getHead(nodeId);
    if (savedHead.seq !== prevSeq || (prevSeq > 0 && savedHead.id !== prevId)) {
      return fail("Witness log head does not match saved checkpoint (possible truncation)");
    }
    return {
      verified: true,
      headSeq: prevSeq,
      headId: prevId || null,
      entries: all.slice(-limit).toReversed(),
      error: null,
    };
  }
}

function sanitizeId(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, "_");
}
