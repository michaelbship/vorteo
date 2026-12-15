import { randomUUID } from "node:crypto";
import type { InstallationConfig } from "./config.js";
import { connectInstallationDaemon } from "./daemon.js";
import { DevEnvironmentConflict } from "./dev-environment-lifecycle.js";

export interface DevIdleHoldInfo {
  id: string;
  startedAt: string;
  reason: string;
}

export interface WithIdleDevContainerOptions {
  /** Release the idle drain hold even when the callback succeeds (used by migrate-data). */
  releaseOnSuccess?: boolean;
  /** Human-facing reason displayed in Installation controls while the hold is active. */
  holdReason?: string;
  onHoldAcquired?: (hold: DevIdleHoldInfo) => void;
  onHoldReleased?: () => void;
}

function formatRunningAgents(agents: ReadonlyArray<{ id: string; title?: string }>): string {
  const names = agents.slice(0, 5).map((agent) => {
    const title = agent.title?.trim();
    return title ? `"${title}"` : agent.id.slice(0, 8);
  });
  const suffix = agents.length > 5 ? ` (+${agents.length - 5} more)` : "";
  return `${names.join(", ")}${suffix}`;
}

function assertDevDaemonSupportsHold(
  config: InstallationConfig,
  daemon: Awaited<ReturnType<typeof connectInstallationDaemon>>,
): void {
  const info = daemon.getLastServerInfoMessage();
  const expected = config.public.environments.find(
    (environment) => environment.kind === "container",
  );
  if (!expected || info?.serverId !== expected.serverId) {
    throw new DevEnvironmentConflict("The connected Dev daemon does not match this installation.");
  }
  if (!info.features?.restartDrainObservation || !info.features.idleRestart) {
    throw new DevEnvironmentConflict(
      "Stop the Dev container first. This daemon cannot verify an idle hold.",
    );
  }
}

function assertIdleBeforeHold(
  before:
    | {
        restartDrainId?: string | null;
        pendingStarts: number;
        agents: ReadonlyArray<{ id: string; title?: string }>;
      }
    | undefined,
): void {
  if (!before) {
    throw new DevEnvironmentConflict(
      "Dev could not report its running agents. Stop the Dev container first, then retry.",
    );
  }
  if (before.agents.length > 0) {
    throw new DevEnvironmentConflict(
      `Dev has running agent(s): ${formatRunningAgents(before.agents)}. Wait for them to finish before continuing.`,
    );
  }
  if (before.restartDrainId !== null || before.pendingStarts) {
    throw new DevEnvironmentConflict(
      "Dev is starting work or already held by another maintenance operation. Retry after it finishes.",
    );
  }
}

function assertHoldConfirmed(
  accepted: boolean,
  restartDrainId: string,
  held:
    | {
        restartDrainId?: string | null;
        pendingStarts: number;
        agents: ReadonlyArray<{ id: string; title?: string }>;
      }
    | undefined,
): void {
  if (
    accepted &&
    held &&
    held.restartDrainId === restartDrainId &&
    !held.pendingStarts &&
    held.agents.length === 0
  ) {
    return;
  }
  const running = held?.agents.length
    ? ` Running agent(s): ${formatRunningAgents(held.agents)}.`
    : "";
  throw new DevEnvironmentConflict(
    `Dev could not confirm the idle hold.${running} Retry after its work finishes.`,
  );
}

/**
 * Hold new starts on the identified Dev daemon while an exclusive Dev operation runs.
 * Refuses immediately if Dev has running agents (naming them), never triggers a restart,
 * and always releases the hold in `finally` unless the container was stopped.
 */
export async function withIdleDevContainer(
  config: InstallationConfig,
  _containerId: string,
  action: () => Promise<void>,
  options?: WithIdleDevContainerOptions,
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
  const holdReason = options?.holdReason ?? "Holding Dev idle for legacy Dev container retirement";
  let attemptedHold = false;
  let completedStop = false;
  try {
    assertDevDaemonSupportsHold(config, daemon);
    const inspect = async () =>
      (await daemon.restartServer(undefined, undefined, { idleMode: "inspect", timeout: 5000 }))
        .impact;
    assertIdleBeforeHold(await inspect());
    attemptedHold = true;
    const result = await daemon.restartServer(undefined, undefined, {
      idleMode: "drain",
      restartDrainId,
      timeout: 5000,
    });
    assertHoldConfirmed(Boolean(result.accepted), restartDrainId, await inspect());
    options?.onHoldAcquired?.({
      id: restartDrainId,
      startedAt: new Date().toISOString(),
      reason: holdReason,
    });
    await action();
    completedStop = options?.releaseOnSuccess !== true;
  } finally {
    try {
      if (attemptedHold && !completedStop) {
        await daemon
          .restartServer(undefined, undefined, {
            idleMode: "cancel-drain",
            restartDrainId,
            timeout: 5000,
          })
          .catch(() => {});
      }
    } finally {
      options?.onHoldReleased?.();
      await daemon.close();
    }
  }
}
