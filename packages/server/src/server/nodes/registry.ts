import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type {
  NodeAuditEntry,
  NodeDirection,
  NodeExecutionProfile,
  NodePairingOffer,
  NodeRegisterInput,
  NodeSummary,
} from "@getpaseo/protocol/nodes";
import {
  atomicWritePrivateFile,
  encodeNodePairingToken,
  fingerprintCertPem,
  loadOrCreateHostNodeIdentity,
  type HostNodeIdentity,
} from "./identity.js";
import { NodeMtlsClient, type NodeTargetConfig, type NodeWireStatus } from "./client.js";
import { NodeAuditWitness, type WitnessHead } from "./witness.js";

interface StoredNodeRecord {
  nodeId: string;
  label: string;
  endpoint: string;
  direction: NodeDirection;
  fingerprint: string;
  nodeCertPem: string;
  profile: NodeExecutionProfile;
  allowedRoots?: string[];
  defaultRoot?: string;
  registeredAt: string;
  lastStatus?: NodeWireStatus;
  lastSeenAt?: string | null;
  lastError?: string | null;
}

function buildOptionalNodeFields(
  rec: StoredNodeRecord,
  st: NodeWireStatus | undefined,
  head: WitnessHead,
): Partial<NodeSummary> {
  const extra: Partial<NodeSummary> = {};
  const allowedRoots = st?.allowedRoots ?? rec.allowedRoots;
  const defaultRoot = st?.defaultRoot ?? rec.defaultRoot;
  const auditHeadId = head.id || st?.auditHeadId;
  if (allowedRoots) extra.allowedRoots = allowedRoots;
  if (defaultRoot) extra.defaultRoot = defaultRoot;
  if (st?.toolchains) extra.toolchains = st.toolchains;
  if (st?.telemetry) extra.telemetry = st.telemetry;
  if (st?.fairShare) extra.fairShare = st.fairShare;
  if (auditHeadId) extra.auditHeadId = auditHeadId;
  if (st?.tailscaleKey?.warning) extra.tailscaleWarning = st.tailscaleKey.warning;
  return extra;
}

const DEFAULT_STATUS_FIELDS = {
  auditMode: "buffered" as const,
  os: "unknown",
  arch: "unknown",
  version: "unknown",
  channel: "beta",
  wireVersion: 1,
  capabilities: [] as string[],
  auditHeadSeq: 0,
  draining: false,
};

function buildNodeSummary(rec: StoredNodeRecord, head: WitnessHead): NodeSummary {
  const st = rec.lastStatus;
  const isOnline = Boolean(st) && !rec.lastError;
  const live = st ?? DEFAULT_STATUS_FIELDS;
  return {
    nodeId: rec.nodeId,
    label: rec.label,
    endpoint: rec.endpoint,
    direction: rec.direction,
    fingerprint: rec.fingerprint,
    profile: st ? st.profile : rec.profile,
    auditMode: live.auditMode,
    os: live.os,
    arch: live.arch,
    version: live.version,
    channel: live.channel,
    wireVersion: live.wireVersion,
    status: isOnline ? "online" : "offline",
    capabilities: live.capabilities,
    auditHeadSeq: Math.max(head.seq, live.auditHeadSeq),
    draining: live.draining,
    lastSeenAt: rec.lastSeenAt ?? null,
    error: rec.lastError ?? null,
    ...buildOptionalNodeFields(rec, st, head),
  };
}

export class ExecutionNodeRegistry {
  private readonly nodesFile: string;
  private readonly witness: NodeAuditWitness;
  private readonly records = new Map<string, StoredNodeRecord>();
  private readyPromise: Promise<void> | null = null;
  private identity!: HostNodeIdentity;
  private client!: NodeMtlsClient;

  constructor(
    private readonly paseoHome: string,
    private readonly hostInfo: { serverId: string; label: string; defaultEndpoint?: string },
  ) {
    this.nodesFile = path.join(paseoHome, "nodes.json");
    this.witness = new NodeAuditWitness(paseoHome);
  }

  private ensureReady(): Promise<void> {
    if (!this.readyPromise) {
      this.readyPromise = this.initAsync();
    }
    return this.readyPromise;
  }

  private async initAsync(): Promise<void> {
    this.identity = await loadOrCreateHostNodeIdentity(this.paseoHome, this.hostInfo.serverId);
    this.client = new NodeMtlsClient(this.identity);
    try {
      const parsed = JSON.parse(await readFile(this.nodesFile, "utf8")) as StoredNodeRecord[];
      if (Array.isArray(parsed)) {
        for (const rec of parsed) {
          if (rec?.nodeId) this.records.set(rec.nodeId, rec);
        }
      }
    } catch {
      // Fresh registry starts empty.
    }
  }

  async createPairingOffer(options?: {
    hostEndpoint?: string;
    direction?: NodeDirection;
    ttlMinutes?: number;
  }): Promise<NodePairingOffer> {
    await this.ensureReady();
    const ttlMinutes = Math.max(1, Math.min(120, options?.ttlMinutes ?? 15));
    const expiresUnix = Math.floor(Date.now() / 1000) + ttlMinutes * 60;
    const direction = options?.direction ?? "inbound";
    const hostEndpoint = options?.hostEndpoint ?? this.hostInfo.defaultEndpoint ?? "";
    const token = encodeNodePairingToken({
      v: 1,
      hostId: this.hostInfo.serverId,
      hostLabel: this.hostInfo.label,
      hostEndpoint,
      hostFingerprint: this.identity.fingerprint,
      hostCertPem: this.identity.certPem,
      nonce: randomBytes(16).toString("hex"),
      expiresAt: expiresUnix,
      direction,
    });
    return {
      token,
      command: `vorteo-node link ${token}`,
      hostId: this.hostInfo.serverId,
      hostLabel: this.hostInfo.label,
      hostFingerprint: this.identity.fingerprint,
      expiresAt: new Date(expiresUnix * 1000).toISOString(),
    };
  }

  async registerNode(input: NodeRegisterInput): Promise<NodeSummary> {
    await this.ensureReady();
    const fingerprint = fingerprintCertPem(input.nodeCertPem);
    const nodeId = input.nodeId?.trim() || `node_${fingerprint.slice(0, 12)}`;
    const record: StoredNodeRecord = {
      nodeId,
      label: input.label.trim(),
      endpoint: input.endpoint.trim(),
      direction: input.direction ?? "inbound",
      fingerprint,
      nodeCertPem: input.nodeCertPem,
      profile: input.profile ?? "full-user",
      ...(input.allowedRoots ? { allowedRoots: input.allowedRoots } : {}),
      ...(input.defaultRoot ? { defaultRoot: input.defaultRoot } : {}),
      registeredAt: new Date().toISOString(),
      lastSeenAt: null,
      lastError: null,
    };
    this.records.set(nodeId, record);
    await this.save();
    if (record.endpoint) {
      await this.refreshOne(nodeId);
    }
    return buildNodeSummary(this.records.get(nodeId)!, this.witness.getCachedHead(nodeId));
  }

  async removeNode(nodeId: string): Promise<void> {
    await this.ensureReady();
    if (!this.records.has(nodeId)) {
      throw new Error(`Unknown execution node: ${nodeId}`);
    }
    this.records.delete(nodeId);
    await this.save();
  }

  async listNodes(): Promise<NodeSummary[]> {
    await this.ensureReady();
    return Array.from(this.records.values()).map((r) =>
      buildNodeSummary(r, this.witness.getCachedHead(r.nodeId)),
    );
  }

  async getNode(nodeId: string): Promise<NodeSummary | null> {
    await this.ensureReady();
    const rec = this.records.get(nodeId);
    return rec ? buildNodeSummary(rec, this.witness.getCachedHead(rec.nodeId)) : null;
  }

  async refreshNodes(nodeId?: string): Promise<NodeSummary[]> {
    await this.ensureReady();
    if (nodeId) {
      await this.refreshOne(nodeId);
      const rec = this.records.get(nodeId);
      return rec ? [buildNodeSummary(rec, this.witness.getCachedHead(rec.nodeId))] : [];
    }
    await Promise.all(Array.from(this.records.keys()).map((id) => this.refreshOne(id)));
    return this.listNodes();
  }

  async setDrain(nodeId: string, draining: boolean): Promise<NodeSummary> {
    await this.ensureReady();
    const rec = this.requireRecord(nodeId);
    await this.client.setDrain(this.targetFor(rec), draining);
    await this.refreshOne(nodeId);
    const updated = this.requireRecord(nodeId);
    return buildNodeSummary(updated, this.witness.getCachedHead(nodeId));
  }

  async syncAndListAudit(
    nodeId: string,
    limit = 100,
  ): Promise<{
    verified: boolean;
    headSeq: number;
    headId: string | null;
    entries: NodeAuditEntry[];
    error: string | null;
  }> {
    await this.ensureReady();
    const rec = this.requireRecord(nodeId);
    if (rec.endpoint) {
      try {
        await this.syncAuditFromNode(rec);
      } catch {
        // Still return locally witnessed log even if node is offline.
      }
    }
    return this.witness.verifyAndList(nodeId, rec.nodeCertPem, limit);
  }

  async execStart(nodeId: string, payload: Record<string, unknown>): Promise<unknown> {
    await this.ensureReady();
    const rec = this.requireRecord(nodeId);
    const result = await this.client.requestJson(
      this.targetFor(rec),
      "POST",
      "/v1/exec/start",
      payload,
    );
    void this.syncAuditSafe(rec);
    return result;
  }

  async execWait(nodeId: string, payload: Record<string, unknown>): Promise<unknown> {
    await this.ensureReady();
    const rec = this.requireRecord(nodeId);
    const result = await this.client.requestJson(
      this.targetFor(rec),
      "POST",
      "/v1/exec/wait",
      payload,
      65_000,
    );
    void this.syncAuditSafe(rec);
    return result;
  }

  async execList(nodeId: string): Promise<unknown> {
    await this.ensureReady();
    const rec = this.requireRecord(nodeId);
    return this.client.requestJson(this.targetFor(rec), "GET", "/v1/exec/list");
  }

  async execCancel(nodeId: string, jobId: string): Promise<unknown> {
    await this.ensureReady();
    const rec = this.requireRecord(nodeId);
    const result = await this.client.requestJson(this.targetFor(rec), "POST", "/v1/exec/cancel", {
      jobId,
    });
    void this.syncAuditSafe(rec);
    return result;
  }

  async fsOp(nodeId: string, payload: Record<string, unknown>): Promise<unknown> {
    await this.ensureReady();
    const rec = this.requireRecord(nodeId);
    const result = await this.client.requestJson(this.targetFor(rec), "POST", "/v1/fs", payload);
    void this.syncAuditSafe(rec);
    return result;
  }

  async transferPush(
    nodeId: string,
    localPath: string,
    remotePath: string,
    attribution: Record<string, string | undefined>,
    options?: { overwrite?: boolean; transferId?: string },
  ) {
    await this.ensureReady();
    const rec = this.requireRecord(nodeId);
    const res = await this.client.pushFile(
      this.targetFor(rec),
      localPath,
      remotePath,
      attribution,
      options,
    );
    await this.syncAuditSafe(rec);
    return res;
  }

  async transferPull(
    nodeId: string,
    remotePath: string,
    localPath: string,
    attribution: Record<string, string | undefined>,
  ) {
    await this.ensureReady();
    const rec = this.requireRecord(nodeId);
    const res = await this.client.pullFile(this.targetFor(rec), remotePath, localPath, attribution);
    await this.syncAuditSafe(rec);
    return res;
  }

  private async refreshOne(nodeId: string): Promise<void> {
    const rec = this.records.get(nodeId);
    if (!rec || !rec.endpoint) return;
    try {
      const status = await this.client.getStatus(this.targetFor(rec));
      rec.lastStatus = status;
      rec.profile = status.profile;
      rec.allowedRoots = status.allowedRoots;
      rec.defaultRoot = status.defaultRoot;
      rec.lastSeenAt = new Date().toISOString();
      rec.lastError = null;
      await this.syncAuditSafe(rec);
    } catch (err) {
      rec.lastError = err instanceof Error ? err.message : String(err);
    }
    await this.save();
  }

  private async syncAuditSafe(rec: StoredNodeRecord): Promise<void> {
    try {
      await this.syncAuditFromNode(rec);
    } catch {
      // Surface tampering explicitly on audit verification or next strict check.
    }
  }

  private async syncAuditFromNode(rec: StoredNodeRecord): Promise<void> {
    const head = await this.witness.getHead(rec.nodeId);
    const page = await this.client.fetchAuditEvents(this.targetFor(rec), head.seq, 500);
    if (page.events?.length) {
      await this.witness.ingestReceipts(rec.nodeId, rec.nodeCertPem, rec.fingerprint, page.events);
    }
  }

  private requireRecord(nodeId: string): StoredNodeRecord {
    const rec = this.records.get(nodeId);
    if (!rec) {
      throw new Error(`Execution node not found: ${nodeId}`);
    }
    if (!rec.endpoint) {
      throw new Error(`Execution node ${nodeId} has no reachable endpoint`);
    }
    return rec;
  }

  private targetFor(rec: StoredNodeRecord): NodeTargetConfig {
    return {
      endpoint: rec.endpoint,
      expectedFingerprint: rec.fingerprint,
    };
  }

  private async save(): Promise<void> {
    await atomicWritePrivateFile(
      this.nodesFile,
      `${JSON.stringify(Array.from(this.records.values()), null, 2)}\n`,
    );
  }
}
