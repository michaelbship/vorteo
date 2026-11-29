import { realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { Logger } from "pino";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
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
    account: pending.runner.account,
    head: pending.review?.headSha,
  };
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
    return localRunnerBinding(await ledgerStore.read(projectId), id, workspace);
  });
  const records = new Map((await storage.list()).map((record) => [record.id, record]));
  let pool = join(resolve(home), "factory", "lean", "runner-workspaces");
  function privateCheckout(cwd: string) {
    const parts = relative(pool, resolve(cwd)).split(sep);
    return (
      parts.length === 2 &&
      /^[a-f0-9]{64}$/u.test(parts[0]!) &&
      /^(builder|reviewer|foreman-op)-/u.test(parts[1]!)
    );
  }
  // Preserve restrictions even if canonicalizing the home or loading workspaces fails.
  for (const record of records.values()) {
    if (record.factoryRunnerProjectId || privateCheckout(record.cwd)) {
      manager.trackFactoryHostRunner(record.id, record.factoryRunnerProjectId ?? null);
    }
  }
  pool = join(await realpath(home), "factory", "lean", "runner-workspaces");
  const projectsToRecover = new Set<string>();
  const workspaceRows = await workspaces.list();
  const projectByWorkspace = new Map(workspaceRows.map((row) => [row.workspaceId, row.projectId]));
  for (const row of workspaceRows) {
    if (!privateCheckout(row.cwd)) continue;
    manager.reserveFactoryWorkspace(row.workspaceId);
    if (row.projectId) projectsToRecover.add(row.projectId);
  }
  for (const record of records.values()) {
    if (record.factoryRunnerProjectId) {
      manager.trackFactoryHostRunner(record.id, record.factoryRunnerProjectId);
      continue;
    }
    if (
      !privateCheckout(record.cwd) &&
      !record.config?.factoryCodexBoundary &&
      !record.config?.factoryReviewHead
    )
      continue;
    manager.trackFactoryHostRunner(record.id, null);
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
      manager.trackFactoryHostRunner(id, project);
      const record = records.get(id);
      if (record && !record.factoryRunnerProjectId) {
        try {
          await storage.recordFactoryRunnerProject(id, project);
        } catch (error) {
          logger.warn({ err: error, agentId: id }, "Could not persist Factory runner enrollment");
        }
      }
    }
  }
}
