import { createHash, createPublicKey, createVerify } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { NodeAuditEntry } from "@getpaseo/protocol/nodes";
import { atomicWritePrivateFile, fingerprintCertPem } from "./identity.js";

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
  rawRecord?: string;
}

export interface WitnessHead {
  seq: number;
  id: string;
}

export function canonicalRecordJson(receipt: WireAuditReceipt): string {
  return receipt.rawRecord ?? JSON.stringify(receipt.record);
}

export function canonicalReceiptJson(receipt: WireAuditReceipt): string {
  return `{"record":${canonicalRecordJson(receipt)},"sig":${JSON.stringify(receipt.sig)}}`;
}

export function computeAuditReceiptId(rawReceiptJson: string): string {
  return createHash("sha256").update(Buffer.from(rawReceiptJson, "utf8")).digest("hex");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => jsonDeepEqual(item, b[idx]));
  }
  if (!isPlainRecord(a) || !isPlainRecord(b)) return false;
  const aKeys = Object.keys(a).filter((k) => a[k] !== undefined);
  const bKeys = Object.keys(b).filter((k) => b[k] !== undefined);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.hasOwn(b, key) && jsonDeepEqual(a[key], b[key]));
}

function verifyRawRecordConsistency(receipt: WireAuditReceipt): boolean {
  if (receipt.rawRecord === undefined) return true;
  try {
    const parsed: unknown = JSON.parse(receipt.rawRecord);
    return jsonDeepEqual(parsed, receipt.record);
  } catch {
    return false;
  }
}

export function verifyWireAuditReceipt(
  receipt: WireAuditReceipt,
  nodeCertPem: string,
  rawRecordJson?: string,
): boolean {
  if (!receipt.record || receipt.record.seq <= 0 || !receipt.sig) return false;
  if (rawRecordJson === undefined && !verifyRawRecordConsistency(receipt)) return false;
  const recordStr = rawRecordJson ?? canonicalRecordJson(receipt);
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
  private readonly ingestQueues = new Map<string, Promise<void>>();

  constructor(paseoHome: string) {
    this.dir = path.join(paseoHome, "node-audit");
  }

  private witnessKey(nodeId: string, nodeFingerprint?: string): string {
    const base = sanitizeId(nodeId);
    if (!nodeFingerprint) return base;
    return `${base}_${sanitizeId(nodeFingerprint.slice(0, 16))}`;
  }

  private enqueueIngest<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.ingestQueues.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.ingestQueues.set(key, settled);
    void settled.finally(() => {
      if (this.ingestQueues.get(key) === settled) {
        this.ingestQueues.delete(key);
      }
    });
    return run;
  }

  private logPath(nodeId: string, nodeFingerprint?: string): string {
    return path.join(this.dir, `${this.witnessKey(nodeId, nodeFingerprint)}.jsonl`);
  }

  private headPath(nodeId: string, nodeFingerprint?: string): string {
    return path.join(this.dir, `${this.witnessKey(nodeId, nodeFingerprint)}.head.json`);
  }

  getCachedHead(nodeId: string, nodeFingerprint?: string): WitnessHead {
    return this.headCache.get(this.witnessKey(nodeId, nodeFingerprint)) ?? { seq: 0, id: "" };
  }

  async getHead(nodeId: string, nodeFingerprint?: string): Promise<WitnessHead> {
    const key = this.witnessKey(nodeId, nodeFingerprint);
    const cached = this.headCache.get(key);
    if (cached) return cached;
    try {
      const parsed = JSON.parse(
        await readFile(this.headPath(nodeId, nodeFingerprint), "utf8"),
      ) as WitnessHead;
      this.headCache.set(key, parsed);
      return parsed;
    } catch {
      return { seq: 0, id: "" };
    }
  }

  ingestReceipts(
    nodeId: string,
    nodeCertPem: string,
    nodeFingerprint: string,
    receipts: WireAuditReceipt[],
  ): Promise<{ appended: number; head: WitnessHead }> {
    const key = this.witnessKey(nodeId, nodeFingerprint);
    return this.enqueueIngest(key, () =>
      this.ingestReceiptsLocked(nodeId, nodeCertPem, nodeFingerprint, receipts),
    );
  }

  private async ingestReceiptsLocked(
    nodeId: string,
    nodeCertPem: string,
    nodeFingerprint: string,
    receipts: WireAuditReceipt[],
  ): Promise<{ appended: number; head: WitnessHead }> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const key = this.witnessKey(nodeId, nodeFingerprint);
    let head = await this.getHead(nodeId, nodeFingerprint);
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
      if (!verifyWireAuditReceipt(rc, nodeCertPem)) {
        throw new Error(`Invalid ECDSA signature on audit receipt seq ${rc.record.seq}`);
      }
      const nextId = computeAuditReceiptId(canonicalReceiptJson(rc));
      const persisted = JSON.stringify(rc);
      await appendFile(this.logPath(nodeId, nodeFingerprint), `${persisted}\n`, { mode: 0o600 });
      head = { seq: rc.record.seq, id: nextId };
      this.headCache.set(key, head);
      await atomicWritePrivateFile(
        this.headPath(nodeId, nodeFingerprint),
        `${JSON.stringify(head, null, 2)}\n`,
      );
      appended++;
    }
    return { appended, head };
  }

  async verifyAndList(
    nodeId: string,
    nodeCertPem: string,
    limit = 100,
    nodeFingerprint?: string,
  ): Promise<{
    verified: boolean;
    headSeq: number;
    headId: string | null;
    entries: NodeAuditEntry[];
    error: string | null;
  }> {
    const fp = nodeFingerprint ?? fingerprintCertPem(nodeCertPem);
    let raw: string;
    try {
      raw = await readFile(this.logPath(nodeId, fp), "utf8");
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
      if (!verifyWireAuditReceipt(rc, nodeCertPem)) {
        return fail(`Invalid signature at sequence ${rc.record.seq}`);
      }
      prevSeq = rc.record.seq;
      prevId = computeAuditReceiptId(canonicalReceiptJson(rc));
      all.push(toNodeAuditEntry(rc));
    }

    const savedHead = await this.getHead(nodeId, fp);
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
