import type { NodeSummary } from "@getpaseo/protocol/nodes";
import type { Logger } from "pino";
import type { NodeDesktopCallResult } from "../nodes/client.js";
import type { ExecutionNodeRegistry } from "../nodes/registry.js";

export const COMPUTER_USE_BROWSER_TOOLS = new Set<string>([
  "page",
  "get_browser_state",
  "browser_prepare",
  "browser_navigate",
  "browser_motion_policy",
  "browser_click",
  "browser_type",
  "browser_select",
  "browser_dialog",
  "browser_set_input_files",
  "browser_download",
  "browser_pointer",
]);

const DEFAULT_CONTROLLER_LEASE_MS = 30_000;
const MAX_AUDIT_HISTORY = 500;

export interface LocalHostDesktopStatus {
  running: boolean;
  label?: string;
  driverVersion?: string;
  tools?: string[];
  reason?: string;
}

export interface LocalHostDesktopBackend {
  getStatus(): Promise<LocalHostDesktopStatus> | LocalHostDesktopStatus;
  call(
    tool: string,
    args: Record<string, unknown>,
    attribution: Record<string, string | undefined>,
  ): Promise<NodeDesktopCallResult>;
}

export interface ComputerUseTargetInfo {
  targetId: string;
  kind: "host" | "node";
  name: string;
  ready: boolean;
  browserEnabled: boolean;
  driverVersion?: string;
  activeController?: {
    agentId: string;
    tool: string;
    startedAt: number;
    lastCallAt: number;
  };
  tools?: string[];
  reason?: string;
}

export interface ComputerUseAuditEntry {
  timestamp: number;
  targetId: string;
  targetName: string;
  targetKind: "host" | "node";
  tool: string;
  agentId: string;
  workspaceId?: string;
  decision: "allowed" | "denied" | "error";
  durationMs: number;
  imageCount: number;
  reason?: string;
}

export interface ComputerUseThreadScope {
  agentId: string;
  workspaceId?: string;
  computerUseEnabled: boolean;
  attachedNodeIds: readonly string[];
  attachedNodeFingerprints?: Record<string, string>;
  primaryNodeId?: string;
}

export interface ComputerUseBrokerOptions {
  logger?: Pick<Logger, "info" | "warn">;
  localHostBackend?: LocalHostDesktopBackend | null;
  leaseTtlMs?: number;
  now?: () => number;
}

interface ControllerLease {
  agentId: string;
  tool: string;
  startedAt: number;
  lastCallAt: number;
}

export class ComputerUseBroker {
  private readonly leases = new Map<string, ControllerLease>();
  private readonly auditEntries: ComputerUseAuditEntry[] = [];
  private readonly leaseTtlMs: number;
  private readonly now: () => number;
  private localHostBackend: LocalHostDesktopBackend | null;

  public constructor(private readonly options: ComputerUseBrokerOptions = {}) {
    this.leaseTtlMs = options.leaseTtlMs ?? DEFAULT_CONTROLLER_LEASE_MS;
    this.now = options.now ?? (() => Date.now());
    this.localHostBackend = options.localHostBackend ?? null;
  }

  public setLocalHostBackend(backend: LocalHostDesktopBackend | null): void {
    this.localHostBackend = backend;
  }

  public getAuditEntries(): readonly ComputerUseAuditEntry[] {
    return this.auditEntries;
  }

  public getActiveController(targetId: string): ControllerLease | null {
    const lease = this.leases.get(targetId);
    if (!lease) return null;
    if (this.now() - lease.lastCallAt >= this.leaseTtlMs) {
      this.leases.delete(targetId);
      return null;
    }
    return lease;
  }

  public async listTargets(params: {
    scope: ComputerUseThreadScope;
    registry?: Pick<ExecutionNodeRegistry, "listNodes" | "refreshNodesByIds"> | null;
    refresh?: boolean;
  }): Promise<ComputerUseTargetInfo[]> {
    const targets: ComputerUseTargetInfo[] = [];

    targets.push(await this.describeLocalHostTarget());

    const nodes = await this.loadAttachedNodes(
      params.scope.attachedNodeIds,
      params.registry,
      params.refresh,
    );
    for (const node of nodes) {
      targets.push(this.describeNodeTarget(node));
    }
    return targets;
  }

  public async call(params: {
    scope: ComputerUseThreadScope;
    registry?: Pick<ExecutionNodeRegistry, "listNodes" | "getNode" | "desktopCall"> | null;
    pinNodeOnFirstUse?: (
      nodeId: string,
      readFingerprint: () => Promise<string | null>,
    ) => Promise<string>;
    target?: string;
    tool: string;
    args?: Record<string, unknown>;
  }): Promise<{
    target: ComputerUseTargetInfo;
    result: NodeDesktopCallResult;
  }> {
    const startedAt = this.now();
    const { scope, tool } = params;
    const args = params.args ?? {};

    if (!scope.computerUseEnabled) {
      const reason =
        "Computer Use is turned off for this thread. Ask the owner to enable the Computer Use toggle in this thread's controls.";
      this.recordAudit({
        targetId: params.target ?? "unspecified",
        targetName: params.target ?? "unspecified",
        targetKind: "host",
        tool,
        agentId: scope.agentId,
        workspaceId: scope.workspaceId,
        decision: "denied",
        durationMs: 0,
        imageCount: 0,
        reason,
      });
      throw new Error(reason);
    }

    const resolved = await this.resolveTarget({
      scope,
      registry: params.registry,
      requested: params.target,
    });

    if (!resolved.info.ready) {
      const reason =
        resolved.info.reason ??
        `Computer Use is not ready on ${resolved.info.name} (${resolved.info.targetId}).`;
      this.recordAudit({
        targetId: resolved.info.targetId,
        targetName: resolved.info.name,
        targetKind: resolved.info.kind,
        tool,
        agentId: scope.agentId,
        workspaceId: scope.workspaceId,
        decision: "denied",
        durationMs: 0,
        imageCount: 0,
        reason,
      });
      throw new Error(reason);
    }

    if (COMPUTER_USE_BROWSER_TOOLS.has(tool) && !resolved.info.browserEnabled) {
      const reason = `Browser automation is turned off on ${resolved.info.name} (${resolved.info.targetId}). Turn on "Allow browser automation" in that machine's Computer Use card to use ${tool}.`;
      this.recordAudit({
        targetId: resolved.info.targetId,
        targetName: resolved.info.name,
        targetKind: resolved.info.kind,
        tool,
        agentId: scope.agentId,
        workspaceId: scope.workspaceId,
        decision: "denied",
        durationMs: 0,
        imageCount: 0,
        reason,
      });
      throw new Error(reason);
    }

    if (resolved.node && params.registry) {
      await verifyNodeFingerprint({
        registry: params.registry,
        nodeId: resolved.node.nodeId,
        expectedFingerprints: scope.attachedNodeFingerprints,
        pinNodeOnFirstUse: params.pinNodeOnFirstUse,
      });
    }

    this.acquireLease(resolved.info.targetId, scope.agentId, tool);

    const attribution = {
      agentId: scope.agentId,
      threadId: scope.agentId,
      workspaceId: scope.workspaceId,
    };

    try {
      const result =
        resolved.info.kind === "host"
          ? await this.localHostBackend!.call(tool, args, attribution)
          : await params.registry!.desktopCall(resolved.info.targetId, {
              tool,
              arguments: args,
              attribution,
            });

      if (tool === "end_session") {
        this.releaseLease(resolved.info.targetId, scope.agentId);
      } else {
        this.touchLease(resolved.info.targetId, scope.agentId, tool);
      }

      this.recordAudit({
        targetId: resolved.info.targetId,
        targetName: resolved.info.name,
        targetKind: resolved.info.kind,
        tool,
        agentId: scope.agentId,
        workspaceId: scope.workspaceId,
        decision: "allowed",
        durationMs: Math.max(0, this.now() - startedAt),
        imageCount: result.images.length,
      });

      return { target: resolved.info, result };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.recordAudit({
        targetId: resolved.info.targetId,
        targetName: resolved.info.name,
        targetKind: resolved.info.kind,
        tool,
        agentId: scope.agentId,
        workspaceId: scope.workspaceId,
        decision: "error",
        durationMs: Math.max(0, this.now() - startedAt),
        imageCount: 0,
        reason,
      });
      throw err;
    }
  }

  public async stop(params: {
    scope: ComputerUseThreadScope;
    registry?: Pick<ExecutionNodeRegistry, "listNodes" | "getNode" | "desktopCall"> | null;
    pinNodeOnFirstUse?: (
      nodeId: string,
      readFingerprint: () => Promise<string | null>,
    ) => Promise<string>;
    target?: string;
    session?: string;
  }): Promise<{ stoppedTargets: string[] }> {
    const { scope } = params;
    if (!scope.computerUseEnabled) {
      const reason =
        "Computer Use is turned off for this thread. Ask the owner to enable the Computer Use toggle in this thread's controls.";
      this.recordAudit({
        targetId: params.target ?? "unspecified",
        targetName: params.target ?? "unspecified",
        targetKind: "host",
        tool: "computer_stop",
        agentId: scope.agentId,
        workspaceId: scope.workspaceId,
        decision: "denied",
        durationMs: 0,
        imageCount: 0,
        reason,
      });
      throw new Error(reason);
    }

    const targetsToStop = await this.resolveTargetsToStop(params);
    const stoppedTargets: string[] = [];

    for (const item of targetsToStop) {
      const active = this.getActiveController(item.id);
      if (active && active.agentId !== scope.agentId) {
        const reason = `Desktop target "${item.id}" is currently controlled by another thread (${active.agentId}, last action ${active.tool}). Only the controlling thread can stop its session.`;
        this.recordAudit({
          targetId: item.id,
          targetName: item.name,
          targetKind: item.kind,
          tool: "computer_stop",
          agentId: scope.agentId,
          workspaceId: scope.workspaceId,
          decision: "denied",
          durationMs: 0,
          imageCount: 0,
          reason,
        });
        throw new Error(reason);
      }

      if (item.kind === "node" && params.registry) {
        try {
          await verifyNodeFingerprint({
            registry: params.registry,
            nodeId: item.id,
            expectedFingerprints: scope.attachedNodeFingerprints,
            pinNodeOnFirstUse: params.pinNodeOnFirstUse,
          });
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          this.recordAudit({
            targetId: item.id,
            targetName: item.name,
            targetKind: item.kind,
            tool: "computer_stop",
            agentId: scope.agentId,
            workspaceId: scope.workspaceId,
            decision: "denied",
            durationMs: 0,
            imageCount: 0,
            reason,
          });
          throw err;
        }
      }

      this.leases.delete(item.id);
      stoppedTargets.push(item.id);
      await this.dispatchBestEffortEndSession(item, scope, params);
      this.recordAudit({
        targetId: item.id,
        targetName: item.name,
        targetKind: item.kind,
        tool: "computer_stop",
        agentId: scope.agentId,
        workspaceId: scope.workspaceId,
        decision: "allowed",
        durationMs: 0,
        imageCount: 0,
      });
    }
    return { stoppedTargets };
  }

  private async resolveTargetsToStop(params: {
    scope: ComputerUseThreadScope;
    registry?: Pick<ExecutionNodeRegistry, "listNodes"> | null;
    target?: string;
  }): Promise<Array<{ id: string; kind: "host" | "node"; name: string }>> {
    if (params.target?.trim()) {
      const resolved = await this.resolveTarget({
        scope: params.scope,
        registry: params.registry,
        requested: params.target,
      });
      return [
        {
          id: resolved.info.targetId,
          kind: resolved.info.kind,
          name: resolved.info.name,
        },
      ];
    }
    const owned: Array<{ id: string; kind: "host" | "node"; name: string }> = [];
    for (const [targetId] of this.leases) {
      const active = this.getActiveController(targetId);
      if (active && active.agentId === params.scope.agentId) {
        owned.push({
          id: targetId,
          kind: targetId === "host" ? "host" : "node",
          name: targetId,
        });
      }
    }
    return owned;
  }

  private async dispatchBestEffortEndSession(
    item: { id: string; kind: "host" | "node" },
    scope: ComputerUseThreadScope,
    params: {
      registry?: Pick<ExecutionNodeRegistry, "desktopCall"> | null;
      session?: string;
    },
  ): Promise<void> {
    const args = params.session ? { session: params.session } : {};
    const attribution = {
      agentId: scope.agentId,
      threadId: scope.agentId,
      workspaceId: scope.workspaceId,
    };
    try {
      if (item.kind === "host" && this.localHostBackend) {
        await this.localHostBackend.call("end_session", args, attribution);
      } else if (item.kind === "node" && params.registry) {
        await params.registry.desktopCall(item.id, {
          tool: "end_session",
          arguments: args,
          attribution,
        });
      }
    } catch {
      // Best-effort driver session end; local lease is already released.
    }
  }

  private acquireLease(targetId: string, agentId: string, tool: string): void {
    const now = this.now();
    const active = this.getActiveController(targetId);
    if (active && active.agentId !== agentId) {
      throw new Error(
        `Desktop target "${targetId}" is currently controlled by another thread (${active.agentId}, last action ${active.tool}). Wait until it finishes or stop that session.`,
      );
    }
    if (!active) {
      this.leases.set(targetId, {
        agentId,
        tool,
        startedAt: now,
        lastCallAt: now,
      });
    } else {
      active.tool = tool;
      active.lastCallAt = now;
    }
  }

  private touchLease(targetId: string, agentId: string, tool: string): void {
    const active = this.leases.get(targetId);
    if (active && active.agentId === agentId) {
      active.tool = tool;
      active.lastCallAt = this.now();
    }
  }

  private releaseLease(targetId: string, agentId: string): void {
    const active = this.leases.get(targetId);
    if (active && active.agentId === agentId) {
      this.leases.delete(targetId);
    }
  }

  private async describeLocalHostTarget(): Promise<ComputerUseTargetInfo> {
    const active = this.getActiveController("host") ?? undefined;
    if (!this.localHostBackend) {
      return {
        targetId: "host",
        kind: "host",
        name: "This Host",
        ready: false,
        browserEnabled: false,
        ...(active ? { activeController: active } : {}),
        reason: "No local desktop driver is configured on this Host.",
      };
    }
    const status = await this.localHostBackend.getStatus();
    const tools = status.tools ?? [];
    return {
      targetId: "host",
      kind: "host",
      name: status.label || "This Host",
      ready: status.running,
      browserEnabled: tools.includes("browser_navigate"),
      ...(status.driverVersion ? { driverVersion: status.driverVersion } : {}),
      ...(active ? { activeController: active } : {}),
      ...(tools.length > 0 ? { tools } : {}),
      ...(!status.running
        ? { reason: status.reason ?? "Computer Use is turned off on this Host." }
        : {}),
    };
  }

  private describeNodeTarget(node: NodeSummary): ComputerUseTargetInfo {
    const active = this.getActiveController(node.nodeId) ?? undefined;
    const hasCap = node.capabilities.includes("desktop");
    const desk = node.desktop;
    const ready = node.status === "online" && hasCap && desk?.running === true;
    const tools = desk?.tools ?? [];
    let reason: string | undefined;
    if (node.status !== "online") {
      reason = `Node "${node.label}" is ${node.status}.`;
    } else if (!hasCap) {
      reason = `Desktop capability is not granted to this Host on "${node.label}". Enable this Host in that Node's Computer Use card.`;
    } else if (!desk?.running) {
      reason = `Computer Use is turned off on "${node.label}". Turn on the switch in that Node's Computer Use card.`;
    }
    return {
      targetId: node.nodeId,
      kind: "node",
      name: node.label || node.nodeId,
      ready,
      browserEnabled: tools.includes("browser_navigate"),
      ...(desk?.driverVersion ? { driverVersion: desk.driverVersion } : {}),
      ...(active ? { activeController: active } : {}),
      ...(tools.length > 0 ? { tools } : {}),
      ...(reason ? { reason } : {}),
    };
  }

  private async loadAttachedNodes(
    attachedNodeIds: readonly string[],
    registry?:
      | (Pick<ExecutionNodeRegistry, "listNodes"> &
          Partial<Pick<ExecutionNodeRegistry, "refreshNodesByIds">>)
      | null,
    refresh?: boolean,
  ): Promise<NodeSummary[]> {
    if (!registry || attachedNodeIds.length === 0) {
      return [];
    }
    if (refresh && registry.refreshNodesByIds) {
      return registry.refreshNodesByIds(attachedNodeIds);
    }
    const all = await registry.listNodes();
    const attachedSet = new Set(attachedNodeIds);
    return all.filter((node) => attachedSet.has(node.nodeId));
  }

  private async resolveTarget(params: {
    scope: ComputerUseThreadScope;
    registry?: Pick<ExecutionNodeRegistry, "listNodes"> | null;
    requested?: string;
  }): Promise<{ info: ComputerUseTargetInfo; node?: NodeSummary }> {
    const requested = params.requested?.trim();
    const nodes = await this.loadAttachedNodes(
      params.scope.attachedNodeIds,
      params.registry,
      false,
    );

    if (requested) {
      const lower = requested.toLowerCase();
      if (lower === "host" || lower === "local") {
        return { info: await this.describeLocalHostTarget() };
      }
      const matched = nodes.find(
        (node) =>
          node.nodeId === requested ||
          node.label.trim().toLowerCase() === lower ||
          node.nodeId.toLowerCase() === lower,
      );
      if (!matched) {
        const names = ["host", ...nodes.map((node) => `${node.label} (${node.nodeId})`)].join(", ");
        throw new Error(
          `Computer Use target "${requested}" is not attached to this thread. Available targets: ${names}.`,
        );
      }
      return { info: this.describeNodeTarget(matched), node: matched };
    }

    // No explicit target: prefer the thread's primary node if ready, else a single ready node,
    // else the local host if ready.
    if (params.scope.primaryNodeId) {
      const primary = nodes.find((node) => node.nodeId === params.scope.primaryNodeId);
      if (primary) {
        const info = this.describeNodeTarget(primary);
        if (info.ready) return { info, node: primary };
      }
    }
    const readyNodes = nodes
      .map((node) => ({ node, info: this.describeNodeTarget(node) }))
      .filter((entry) => entry.info.ready);
    if (readyNodes.length === 1) {
      return readyNodes[0]!;
    }
    const localHost = await this.describeLocalHostTarget();
    if (localHost.ready && readyNodes.length === 0) {
      return { info: localHost };
    }
    if (readyNodes.length > 1) {
      const names = readyNodes.map((e) => `${e.info.name} (${e.info.targetId})`).join(", ");
      throw new Error(
        `Multiple Computer Use targets are ready (${names}). Pass target explicitly.`,
      );
    }
    throw new Error(
      "No Computer Use target is ready on this thread. Call computer_targets to inspect target status.",
    );
  }

  private recordAudit(entry: Omit<ComputerUseAuditEntry, "timestamp">): void {
    const fullEntry: ComputerUseAuditEntry = {
      timestamp: this.now(),
      ...entry,
    };
    this.auditEntries.push(fullEntry);
    if (this.auditEntries.length > MAX_AUDIT_HISTORY) {
      this.auditEntries.splice(0, this.auditEntries.length - MAX_AUDIT_HISTORY);
    }
    this.options.logger?.info(
      {
        computerUse: fullEntry,
      },
      `computer_use.${fullEntry.decision}: ${fullEntry.tool} on ${fullEntry.targetId}`,
    );
  }
}

async function verifyNodeFingerprint(params: {
  registry: Pick<ExecutionNodeRegistry, "getNode">;
  nodeId: string;
  expectedFingerprints: Record<string, string> | undefined;
  pinNodeOnFirstUse?: (
    nodeId: string,
    readFingerprint: () => Promise<string | null>,
  ) => Promise<string>;
}): Promise<void> {
  const readFingerprint = async () =>
    (await params.registry.getNode(params.nodeId))?.fingerprint ?? null;
  let expected = params.expectedFingerprints?.[params.nodeId];
  if (!expected) {
    if (!params.pinNodeOnFirstUse) {
      throw new Error(
        `Node "${params.nodeId}" has no certificate pin on this thread; re-attach it from the profile menu.`,
      );
    }
    expected = await params.pinNodeOnFirstUse(params.nodeId, readFingerprint);
  }
  const live = await readFingerprint();
  if (!live) {
    throw new Error(`Node "${params.nodeId}" is not registered on this Host.`);
  }
  if (live !== expected) {
    throw new Error(
      `Node "${params.nodeId}" certificate fingerprint changed since attachment; re-attach this node before allowing desktop control.`,
    );
  }
}
