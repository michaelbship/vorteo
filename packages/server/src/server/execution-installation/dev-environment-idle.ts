import { randomUUID } from "node:crypto";
import type { InstallationConfig } from "./config.js";
import { connectInstallationDaemon } from "./daemon.js";
import { DevEnvironmentConflict } from "./dev-environment-lifecycle.js";

export function formatRunningAgents(agents: ReadonlyArray<{ id: string; title?: string }>): string {
  const names = agents.slice(0, 5).map((agent) => {
    const title = agent.title?.trim();
    return title ? `"${title}"` : agent.id.slice(0, 8);
  });
  const suffix = agents.length > 5 ? ` (+${agents.length - 5} more)` : "";
  return `${names.join(", ")}${suffix}`;
}

/** What the Dev daemon said about its running agents, or that it could not be asked. */
export interface RunningDevAgents {
  /** False when the daemon did not answer, so "no agents" is not known. */
  reachable: boolean;
  agents: Array<{ id: string; label: string }>;
}

/**
 * Read-only inspection of running agents on a running Dev container daemon. Never sends drain,
 * hold, cancel, or restart requests. A daemon that cannot be reached, does not answer in time or
 * is not this installation's reports `reachable: false` instead of an empty list.
 */
export async function probeRunningDevAgents(config: InstallationConfig): Promise<RunningDevAgents> {
  const unknown: RunningDevAgents = { reachable: false, agents: [] };
  let daemon;
  try {
    daemon = await connectInstallationDaemon(config, "container");
  } catch {
    return unknown;
  }
  try {
    const info = daemon.getLastServerInfoMessage();
    const expected = config.public.environments.find(
      (environment) => environment.kind === "container",
    );
    if (!expected || info?.serverId !== expected.serverId) return unknown;
    const reply = await daemon.restartServer(undefined, undefined, {
      idleMode: "inspect",
      timeout: 3_000,
    });
    if (!reply.impact) return unknown;
    return {
      reachable: true,
      agents: reply.impact.agents.map((agent) => ({
        id: agent.id,
        label: agent.title?.trim() || agent.id.slice(0, 8),
      })),
    };
  } catch {
    return unknown;
  } finally {
    await daemon.close().catch(() => {});
  }
}

/**
 * Hold new starts on the identified Dev daemon before stopping its container during Step 3 removal.
 */
export async function withIdleDevContainer(
  config: InstallationConfig,
  _containerId: string,
  action: () => Promise<void>,
) {
  let daemon;
  try {
    daemon = await connectInstallationDaemon(config, "container");
  } catch (error) {
    if (error instanceof DevEnvironmentConflict) throw error;
    throw new DevEnvironmentConflict(
      "The Dev container is running in Docker, but its daemon is unreachable. Stop the Dev container in Docker when its work is finished, then retry.",
    );
  }
  const restartDrainId = randomUUID();
  let attemptedHold = false;
  let completedStop = false;
  try {
    const info = daemon.getLastServerInfoMessage();
    const expected = config.public.environments.find(
      (environment) => environment.kind === "container",
    );
    if (!expected || info?.serverId !== expected.serverId) {
      throw new DevEnvironmentConflict(
        "The connected Dev daemon does not match this installation.",
      );
    }
    if (!info.features?.restartDrainObservation || !info.features.idleRestart) {
      throw new DevEnvironmentConflict(
        "Stop the Dev container first. This daemon cannot verify an idle hold.",
      );
    }
    const inspect = async () =>
      (await daemon.restartServer(undefined, undefined, { idleMode: "inspect", timeout: 5000 }))
        .impact;
    const before = await inspect();
    if (!before) {
      throw new DevEnvironmentConflict(
        "Dev could not report its running agents. Stop the Dev container first, then retry.",
      );
    }
    if (before.agents.length > 0) {
      throw new DevEnvironmentConflict(
        `Dev has running agent(s): ${formatRunningAgents(before.agents)}. Stop the Dev container in Docker after they finish, then retry.`,
      );
    }
    if (before.restartDrainId !== null || before.pendingStarts) {
      throw new DevEnvironmentConflict(
        "Dev is starting work or already held by another maintenance operation. Retry after it finishes.",
      );
    }
    attemptedHold = true;
    const result = await daemon.restartServer(undefined, undefined, {
      idleMode: "drain",
      restartDrainId,
      timeout: 5000,
    });
    const held = await inspect();
    if (
      !result.accepted ||
      !held ||
      held.restartDrainId !== restartDrainId ||
      held.pendingStarts ||
      held.agents.length > 0
    ) {
      throw new DevEnvironmentConflict(
        "Dev started work before its idle hold took effect. Retry removal when that work finishes.",
      );
    }
    await action();
    completedStop = true;
  } finally {
    if (attemptedHold && !completedStop) {
      await daemon
        .restartServer(undefined, undefined, {
          idleMode: "cancel-drain",
          restartDrainId,
          timeout: 5000,
        })
        .catch(() => {});
    }
    await daemon.close().catch(() => {});
  }
}
