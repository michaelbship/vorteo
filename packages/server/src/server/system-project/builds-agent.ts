import type { Logger } from "pino";
import type { MutableDaemonConfig, ProviderUsage } from "@getpaseo/protocol/messages";

import type { AgentStorage } from "../agent/agent-storage.js";
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import type { ProviderSnapshotManager } from "../agent/provider-snapshot-manager.js";
import { PROJECT_FACTORY_ROLE_LABEL, roleLabelValue } from "../factory/project/roles.js";
import type { WorkspaceRegistry } from "../workspace-registry.js";
import { buildsSystemCharter } from "./builds-charter.js";
import { readSystemProjectConfig } from "./config.js";
import { configuredSourceCheckout } from "./ensure-system-project.js";
import {
  launchAttempts,
  resolveDefaultLaunch,
  type DefaultLaunchInput,
  type Launch,
} from "./launch-selection.js";
import {
  BUILDS_ROLE,
  SYSTEM_AGENT_LABEL,
  rolesForEnvironment,
  systemPaths,
  type SystemEnvironment,
} from "./manifest.js";
import { readSystemState, updateSystemState } from "./state.js";

export const BUILDS_AGENT_TITLE = "Builds";
// Provider snapshots change in bursts while catalogs load; evaluate once they settle.
const EVALUATE_DEBOUNCE_MS = 2_000;

export interface BuildsAgentInput {
  paseoHome: string;
  environment: SystemEnvironment;
  workspaceRegistry: Pick<WorkspaceRegistry, "list">;
  agentStorage: Pick<AgentStorage, "list" | "get">;
  providers: Pick<ProviderSnapshotManager, "listProviders" | "on" | "off">;
  readUsage: (options: { forceRefresh: boolean }) => Promise<{ providers: ProviderUsage[] }>;
  getSettings: () => MutableDaemonConfig;
  refreshSupport?: DefaultLaunchInput["refreshSupport"];
  onSettingsChange: (handler: () => void) => () => void;
  createAgent: BoundCreateAgentCommand;
  logger: Logger;
}

/**
 * Bootstraps the one top-level Builds agent in the Vorteo :: Builds workspace when
 * `source.checkout` is configured and a primary connection is usable. Never schedules
 * an unasked cron heartbeat and sends no initial prompt (zero tokens at bootstrap).
 * Records the created agent in `system/state.json` so restarts never create a second one.
 */
export function startBuildsAgent(input: BuildsAgentInput): { stop: () => void } {
  if (!rolesForEnvironment(input.environment).some((role) => role.role === BUILDS_ROLE)) {
    return { stop: () => {} };
  }
  const logger = input.logger.child({ module: "system-builds" });
  let stopped = false;
  let running: Promise<void> | null = null;
  let rerun = false;
  let timer: NodeJS.Timeout | null = null;
  let lastReady = "";
  let firstRun = true;

  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    input.providers.off("change", onProvidersChange);
    stopSettings();
  };

  const evaluate = async (): Promise<void> => {
    const done = await ensureBuildsAgent(input, logger, {
      wait: firstRun,
      isStopped: () => stopped,
      refreshUsage: (ready) => {
        const changed = !firstRun && ready !== lastReady;
        lastReady = ready;
        return changed;
      },
    });
    firstRun = false;
    if (done) stop();
  };

  const run = () => {
    if (stopped) return;
    if (running) {
      rerun = true;
      return;
    }
    running = evaluate()
      .catch((error) => logger.warn({ err: error }, "Builds agent setup will retry later"))
      .finally(() => {
        running = null;
        if (rerun && !stopped) {
          rerun = false;
          run();
        }
      });
  };

  const schedule = () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, EVALUATE_DEBOUNCE_MS);
    timer.unref?.();
  };
  const onProvidersChange = () => schedule();

  input.providers.on("change", onProvidersChange);
  const stopSettings = input.onSettingsChange(schedule);
  run();
  return { stop };
}

/** One pass. Returns true once nothing is left to do on this daemon. */
async function ensureBuildsAgent(
  input: BuildsAgentInput,
  logger: Logger,
  options: {
    wait: boolean;
    isStopped: () => boolean;
    refreshUsage: (readyKey: string) => boolean;
  },
): Promise<boolean> {
  const paths = systemPaths(input.paseoHome);
  const state = await readSystemState(paths.state, logger, "the Builds agent");
  if (state === null || state.builds) return true;

  const agents = await input.agentStorage.list();
  const labelled = agents.find((record) => record.labels?.[SYSTEM_AGENT_LABEL] === BUILDS_ROLE);
  if (labelled) {
    await updateSystemState(paths.state, logger, "the Builds agent", (current) => ({
      ...current,
      builds: { agentId: labelled.id, createdAt: labelled.createdAt },
    }));
    return true;
  }

  // Token-safe activation policy: only auto-bootstrap when a valid source.checkout is configured.
  const config = await readSystemProjectConfig(paths.config, logger);
  if (!configuredSourceCheckout(config)) return true;

  const workspace = (await input.workspaceRegistry.list()).find(
    (candidate) => candidate.systemMembership?.role === BUILDS_ROLE && !candidate.archivedAt,
  );
  if (!workspace) return false;

  // If Project Factory already created a factory-builds agent on this System project
  // (or an existing Host already has a live Builds thread inside the adopted workspace),
  // record it instead of creating a duplicate.
  const factoryLabel = roleLabelValue(workspace.projectId, "factory-builds");
  const factoryBuilds =
    agents.find(
      (record) =>
        record.workspaceId === workspace.workspaceId &&
        record.labels?.[PROJECT_FACTORY_ROLE_LABEL] === factoryLabel &&
        !record.archivedAt,
    ) ??
    agents.find(
      (record) =>
        record.labels?.[PROJECT_FACTORY_ROLE_LABEL] === factoryLabel && !record.archivedAt,
    );
  const existingInWorkspace = agents.filter(
    (record) =>
      record.workspaceId === workspace.workspaceId &&
      !record.archivedAt &&
      !record.labels?.["paseo.parent-agent-id"],
  );
  const adoptedBuilds =
    factoryBuilds ??
    existingInWorkspace.find(
      (record) => record.title === BUILDS_AGENT_TITLE || record.title === "Vorteo :: Builds",
    ) ??
    (existingInWorkspace.length === 1 ? existingInWorkspace[0] : undefined);
  if (adoptedBuilds) {
    await updateSystemState(paths.state, logger, "the Builds agent", (current) => ({
      ...current,
      builds: { agentId: adoptedBuilds.id, createdAt: adoptedBuilds.createdAt },
    }));
    return true;
  }

  const launch = await resolveDefaultLaunch(input, options);
  if (options.isStopped()) return true;
  if (!launch) return false;

  const agentId = await createBuildsAgent(input, logger, {
    workspace,
    launch,
    statePath: paths.state,
  });
  return Boolean(agentId);
}

async function createBuildsAgent(
  input: BuildsAgentInput,
  logger: Logger,
  target: {
    workspace: { workspaceId: string; cwd: string };
    launch: Launch;
    statePath: string;
  },
): Promise<string | null> {
  for (const launch of launchAttempts(target.launch)) {
    const created: { id: string | null } = { id: null };
    try {
      await input.createAgent({
        kind: "mcp",
        provider: launch.provider,
        expectedQuotaModel: launch.expectedQuotaModel,
        ...(launch.profileId ? { profileId: launch.profileId } : {}),
        title: BUILDS_AGENT_TITLE,
        cwd: target.workspace.cwd,
        workspaceId: target.workspace.workspaceId,
        config: { systemPrompt: buildsSystemCharter() },
        labels: { [SYSTEM_AGENT_LABEL]: BUILDS_ROLE },
        promptFailure: "log",
        background: true,
        notifyOnFinish: false,
        onCreated: async ({ agentId }) => {
          created.id = agentId;
          await updateSystemState(target.statePath, logger, "the Builds agent", (current) => ({
            ...current,
            builds: { agentId, createdAt: new Date().toISOString() },
          }));
        },
      });
    } catch (error) {
      if (created.id) return created.id;
      logger.warn(
        { err: error, provider: launch.provider, profileId: launch.profileId },
        "Could not create the Builds agent with this launch",
      );
      continue;
    }
    if (created.id) {
      logger.info(
        { agentId: created.id, provider: launch.provider, profileId: launch.profileId },
        "Created the Builds agent",
      );
      return created.id;
    }
  }
  return null;
}
