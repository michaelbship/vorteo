import type { FactoryBuilderSession } from "../../agent/providers/codex/factory-boundary.js";
import type { WorkspaceRegistry } from "../../workspace-registry.js";
import { readManagedBuilderExecutable } from "./builder-provisioning.js";
import { verifiedBuilderPool } from "./machines/host-worktree-custody.js";
import { realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { Logger } from "pino";
import { readFactoryCloseIntent, sessionHostPaths } from "../../session-host/host-files.js";
import { deliveryCloseScope } from "./delivery/runner.js";
import type { FactoryManagedCodexBinding } from "../../session-host/protocol.js";
import { boundDeliveryRunner, type DeliveryLedger } from "./delivery/executor.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../../agent/agent-storage.js";
import { isPrivateAcceptanceWorkspace } from "../../agent/private-acceptance-workspace.js";
import { ProjectFactoryStateStore, projectFactoryStatePath } from "../project/state.js";
import type { LaunchLedger } from "./runners.js";
import { createLeanStateStore } from "./state.js";
import type { LeanLedger } from "./types.js";

export function localRunnerBinding(state: LeanLedger, agentId: string, workspace: string) {
  const ledger = state as LaunchLedger;
  const saved = ledger.runners[agentId];
  if (saved) {
    if (
      saved.serverId !== null ||
      saved.agentId !== agentId ||
      !workspace ||
      saved.workspaceId !== workspace
    )
      return null;
    return {
      role: saved.role,
      privateAcceptance: saved.privateAcceptance,
      account: saved.account,
      head: saved.reviewAccountSelection?.headSha,
    };
  }
  const pending = ledger.pendingRunnerLaunches?.[agentId];
  if (
    !workspace ||
    pending?.workspaceId !== workspace ||
    pending.runner.serverId !== null ||
    pending.runner.agentId !== agentId
  )
    return null;
  return {
    role: pending.runner.role,
    privateAcceptance: pending.runner.privateAcceptance,
    account: pending.runner.account,
    head: pending.review?.headSha,
  };
}

function matchedBuilderIssue(
  ledger: LaunchLedger,
  agentId: string,
  workspaceId: string,
  installation: string,
  providerId: string,
  accountKey: string,
) {
  const saved = ledger.runners[agentId];
  const pending = ledger.pendingRunnerLaunches?.[agentId];
  const runner = saved ?? pending?.runner;
  if (
    !runner ||
    (saved && pending) ||
    saved?.closedAt ||
    runner.installation !== installation ||
    runner.providerType !== "codex" ||
    runner.account !== providerId ||
    runner.accountDefinition !== accountKey ||
    localRunnerBinding(ledger, agentId, workspaceId)?.role !== "lead"
  )
    return null;
  return saved?.issue ?? pending?.issue;
}

/** Resolve a project provision from the registered checkout and sealed launch, including
 * the reservation before the first session has been persisted. No path comes from a brief. */
export function createBuilderExecutableResolver(
  home: string,
  serverId: string,
  workspaces: Pick<WorkspaceRegistry, "list" | "get">,
) {
  const projects = new ProjectFactoryStateStore(projectFactoryStatePath(home));
  const state = createLeanStateStore(home);
  return async (session: FactoryBuilderSession, providerId: string, accountKey: string) => {
    const workspace = await registeredCheckout(session);
    if (!workspace?.projectId) return null;
    const branch = /^factory\/issue-([1-9]\d*)$/u.exec(workspace.branch ?? "");
    if (!branch) return null;
    const projectId = workspace.projectId;
    const project = (await projects.read()).projects[projectId];
    if (
      !project?.enabled ||
      project.mode !== "lean" ||
      project.home?.environment !== "host" ||
      project.home.projectId !== projectId
    )
      return null;
    const binary = await readManagedBuilderExecutable(
      home,
      serverId,
      projectId,
      project.repository,
    );
    if (!binary) return null;
    const issue = matchedBuilderIssue(
      (await state.read(projectId)) as LaunchLedger,
      session.agentId,
      workspace.workspaceId,
      `${serverId}/${projectId}`,
      providerId,
      accountKey,
    );
    if (
      !issue ||
      issue !== Number(branch[1]) ||
      !(await verifiedBuilderPool(home, projectId, issue, workspace))
    )
      throw new Error(
        "The configured Builder executable requires the assigned managed account and its sealed Factory checkout.",
      );
    return binary;
  };
  async function registeredCheckout(session: FactoryBuilderSession) {
    const workspace = session.workspaceId
      ? await workspaces.get(session.workspaceId)
      : await exactCheckout(session.cwd);
    if (
      !workspace?.projectId ||
      workspace.archivedAt ||
      (session.cwd && workspace.cwd !== session.cwd)
    )
      return null;
    return workspace;
  }
  async function exactCheckout(cwd: string | undefined) {
    if (!cwd) return null;
    const matches = (await workspaces.list()).filter((w) => w.cwd === cwd && !w.archivedAt);
    return matches.length === 1 ? matches[0] : null;
  }
}

async function pendingDeliveryHostClose(
  home: string,
  ledger: DeliveryLedger & LaunchLedger,
  agentId: string,
  workspaceId: string,
) {
  const saved = ledger.runners[agentId];
  if (saved?.role !== "delivery" || saved.serverId !== null || saved.closedAt !== null)
    return false;
  for (const run of Object.values(ledger.delivery.runs ?? {})) {
    const runner = run.runner;
    if (
      !runner ||
      !run.runnerRequired ||
      runner.runId !== run.id ||
      runner.commit !== run.commit ||
      runner.kind !== run.kind ||
      runner.closedAt ||
      runner.agentId !== agentId ||
      runner.workspaceId !== workspaceId ||
      runner.account !== saved.account ||
      runner.accountDefinition !== saved.accountDefinition ||
      runner.providerType !== saved.providerType
    )
      continue;
    const scope = deliveryCloseScope(runner);
    if (scope && (await readFactoryCloseIntent(sessionHostPaths(home).directory, scope)))
      return true;
  }
  return false;
}

// Workspaces and agent records come from initialized daemon registries. A private checkout
// scopes recovery only. Enrollment requires a matching row in the local launch ledger.
export async function initializeRunnerProvenance(
  home: string,
  storage: AgentStorage,
  manager: AgentManager,
  workspaces: {
    get(id: string): Promise<{ projectId?: string | null; archivedAt?: string | null } | null>;
    list(): Promise<{ workspaceId: string; cwd: string; projectId?: string | null }[]>;
  },
  logger: Logger,
  ledgerStore = createLeanStateStore(home),
) {
  const projects = new ProjectFactoryStateStore(projectFactoryStatePath(home));
  manager.setFactoryHostRunnerLookup(async (id, workspace, projectId) => {
    const current = await workspaces.get(workspace);
    if (!current || current.projectId !== projectId || current.archivedAt) return null;
    const project = (await projects.read()).projects[projectId];
    if (!project?.enabled || project.paused || project.drain || project.mode !== "lean")
      return null;
    const ledger = await ledgerStore.read(projectId);
    const local = localRunnerBinding(ledger, id, workspace);
    if (local?.role !== "delivery") return local;
    return {
      ...local,
      deliveryClosing: await pendingDeliveryHostClose(home, ledger, id, workspace),
    };
  });
  const records = new Map((await storage.list()).map((record) => [record.id, record]));
  const roots = new Set([join(resolve(home), "factory", "lean")]);
  const privateWorkspaces = new Set<string>();
  function privateCheckout(cwd: string) {
    const checkout = resolve(cwd);
    for (const root of roots) {
      const suffix = relative(root, checkout);
      const [pool, directory, name, ...rest] = (
        process.platform === "win32" ? suffix.toLowerCase() : suffix
      ).split(sep);
      if (
        pool === "delivery-runners" &&
        name === undefined &&
        /^wks_delivery_[a-f0-9]{32}$/u.test(directory ?? "")
      )
        return true;
      if (
        pool === "runner-workspaces" &&
        rest.length === 0 &&
        /^[a-f0-9]{64}$/u.test(directory ?? "") &&
        /^(builder|reviewer|foreman-op|acceptance-private)-/u.test(name ?? "")
      )
        return true;
    }
    return false;
  }
  function needsRecovery(record: StoredAgentRecord): boolean {
    return (
      Boolean(record.workspaceId && privateWorkspaces.has(record.workspaceId)) ||
      privateCheckout(record.cwd) ||
      Boolean(record.config?.factoryCodexBoundary || record.config?.factoryReviewHead)
    );
  }
  try {
    roots.add(join(await realpath(home), "factory", "lean"));
  } finally {
    // Preserve restrictions even if canonicalizing the home or loading workspaces fails.
    for (const record of records.values()) {
      if (record.factoryRunnerProjectId || needsRecovery(record)) {
        const privateAcceptance =
          record.factoryPrivateAcceptance || isPrivateAcceptanceWorkspace(record.cwd);
        manager.trackFactoryHostRunner(
          record.id,
          record.factoryRunnerProjectId ?? null,
          privateAcceptance ? true : undefined,
        );
      }
    }
  }
  const projectsToRecover = new Set<string>();
  const workspaceRows = await workspaces.list();
  const projectByWorkspace = new Map(workspaceRows.map((row) => [row.workspaceId, row.projectId]));
  for (const row of workspaceRows) {
    if (!privateCheckout(row.cwd)) continue;
    privateWorkspaces.add(row.workspaceId);
    manager.reserveFactoryWorkspace(row.workspaceId);
    if (row.projectId) projectsToRecover.add(row.projectId);
  }
  for (const record of records.values()) {
    if (record.factoryRunnerProjectId) {
      manager.trackFactoryHostRunner(
        record.id,
        record.factoryRunnerProjectId,
        record.factoryPrivateAcceptance,
      );
      projectsToRecover.add(record.factoryRunnerProjectId);
      continue;
    }
    // A daemon-registered private workspace can identify an orphaned runner even when
    // the stored cwd has drifted. Only the ledger can restore its project authority.
    if (!needsRecovery(record)) continue;
    manager.trackFactoryHostRunner(
      record.id,
      null,
      isPrivateAcceptanceWorkspace(record.cwd) ? true : undefined,
    );
    const project = record.workspaceId && projectByWorkspace.get(record.workspaceId);
    if (project) projectsToRecover.add(project);
  }
  for (const project of projectsToRecover) {
    try {
      await enrollProject(project);
    } catch (error) {
      logger.warn({ err: error, project }, "Factory runner reservations require recovery");
    }
  }
  async function enrollProject(project: string) {
    const ledger = (await ledgerStore.read(project)) as LaunchLedger;
    const ids = new Set([
      ...Object.keys(ledger.runners),
      ...Object.keys(ledger.pendingRunnerLaunches ?? {}),
    ]);
    for (const id of ids) {
      const pending = ledger.pendingRunnerLaunches?.[id];
      const saved = ledger.runners[id];
      // A local saved identity must stay restricted even when its historical
      // registration predates sealed workspace evidence. Admission checks both.
      if (
        saved
          ? saved.agentId !== id || saved.serverId !== null
          : !localRunnerBinding(ledger, id, pending?.workspaceId ?? "")
      )
        continue;
      const privateAcceptance = saved?.privateAcceptance ?? pending?.runner.privateAcceptance;
      manager.trackFactoryHostRunner(id, project, privateAcceptance);
      const record = records.get(id);
      if (
        record &&
        (!record.factoryRunnerProjectId || (privateAcceptance && !record.factoryPrivateAcceptance))
      ) {
        try {
          await storage.recordFactoryRunnerProject(id, project, undefined, privateAcceptance);
        } catch (error) {
          logger.warn({ err: error, agentId: id }, "Could not persist Factory runner enrollment");
        }
      }
    }
  }
}

function deliveryStorageMatches(
  stored: StoredAgentRecord,
  agentId: string,
  workspaceId: string,
  binding: FactoryManagedCodexBinding,
) {
  return (
    stored.id === agentId &&
    !stored.archivedAt &&
    stored.workspaceId === workspaceId &&
    stored.provider === binding.providerId &&
    stored.config?.modeId === "auto" &&
    stored.config.factoryCodexBoundary === "no-tool-effects" &&
    binding.boundary === "no-tool-effects"
  );
}

function deliveryLaunchMatches(
  saved: LaunchLedger["runners"][string] | undefined,
  agentId: string,
  workspaceId: string,
  installation: string,
  binding: FactoryManagedCodexBinding,
) {
  return (
    saved?.role === "delivery" &&
    saved.agentId === agentId &&
    saved.workspaceId === workspaceId &&
    saved.account === binding.providerId &&
    saved.accountDefinition === binding.accountKey &&
    saved.providerType === "codex" &&
    saved.installation === installation &&
    saved.serverId === null &&
    saved.closedAt === null
  );
}

function deliveryRunRetention(
  ledger: DeliveryLedger & LaunchLedger,
  agentId: string,
  workspaceId: string,
  installation: string,
  binding: FactoryManagedCodexBinding,
  paused: boolean,
) {
  const lock = ledger.delivery.lock;
  if (!lock) return null;
  const run = ledger.delivery.runs?.[lock.job.id];
  const runner = run && boundDeliveryRunner(run, lock, installation, lock.laneEpoch);
  if (
    !runner ||
    !run.runnerRequired ||
    run.state !== "running" ||
    runner.agentId !== agentId ||
    runner.workspaceId !== workspaceId ||
    runner.providerType !== "codex" ||
    runner.account !== binding.providerId ||
    runner.accountDefinition !== binding.accountKey ||
    runner.readyAt ||
    runner.closedAt
  )
    return null;
  // Old entries and admitted turns remain in custody for explicit reconciliation.
  return !paused &&
    runner.providerCreateFence &&
    runner.openAttemptedAt &&
    runner.providerCreateStartedAt &&
    !runner.firstTurnStartedAt
    ? ("attach" as const)
    : ("retain" as const);
}

/** Boot can preserve the uniquely keyed managed session, not open or send a prompt to it. */
export function createHostedDeliveryRetention(
  home: string,
  serverId: string,
  workspaces: {
    get(
      id: string,
    ): Promise<{ projectId?: string | null; cwd: string; archivedAt?: string | null } | null>;
  },
  storage: Pick<AgentStorage, "get">,
  environment: { environment: "host" | "container" } | null,
) {
  if (environment?.environment !== "host") return undefined;
  const projects = new ProjectFactoryStateStore(projectFactoryStatePath(home));
  const ledgerStore = createLeanStateStore(home);
  return async (agentId: string, binding: FactoryManagedCodexBinding) => {
    const stored = await storage.get(agentId);
    const workspaceId = `wks_delivery_${agentId.replaceAll("-", "")}`;
    const projectId = stored?.factoryRunnerProjectId;
    if (
      !/^[a-f0-9]{32}$/u.test(agentId.replaceAll("-", "")) ||
      !stored ||
      !projectId ||
      !deliveryStorageMatches(stored, agentId, workspaceId, binding)
    )
      return null;
    const [workspace, projectState, canonicalHome] = await Promise.all([
      workspaces.get(workspaceId),
      projects.read(),
      realpath(home),
    ]);
    const cwd = join(canonicalHome, "factory", "lean", "delivery-runners", workspaceId);
    const project = projectState.projects[projectId];
    if (
      workspace?.projectId !== projectId ||
      workspace.archivedAt ||
      workspace.cwd !== cwd ||
      stored.cwd !== cwd ||
      !project?.enabled ||
      project.mode !== "lean" ||
      project.home?.environment !== "host" ||
      project.home.projectId !== projectId
    )
      return null;
    const ledger: DeliveryLedger & LaunchLedger = await ledgerStore.read(projectId);
    const installation = `${serverId}/${projectId}`;
    if (
      !deliveryLaunchMatches(ledger.runners[agentId], agentId, workspaceId, installation, binding)
    )
      return null;
    return retentionForDeliveryState(
      home,
      ledger,
      stored,
      workspaceId,
      installation,
      binding,
      Boolean(project.paused || project.drain),
    );
  };
}

async function retentionForDeliveryState(
  home: string,
  ledger: DeliveryLedger & LaunchLedger,
  stored: StoredAgentRecord,
  workspaceId: string,
  installation: string,
  binding: FactoryManagedCodexBinding,
  paused: boolean,
) {
  if (await pendingDeliveryHostClose(home, ledger, stored.id, workspaceId))
    return "retain" as const;
  return stored.persistence
    ? null
    : deliveryRunRetention(ledger, stored.id, workspaceId, installation, binding, paused);
}
