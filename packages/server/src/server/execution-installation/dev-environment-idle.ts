import { randomUUID } from "node:crypto";
import type { InstallationConfig } from "./config.js";
import { connectInstallationDaemon } from "./daemon.js";
import { DevEnvironmentConflict } from "./dev-environment-lifecycle.js";

/** Hold new starts on the identified Dev daemon until its exact container has stopped. */
export async function withIdleDevContainer(
  config: InstallationConfig,
  _containerId: string,
  stop: () => Promise<void>,
) {
  let daemon;
  try {
    daemon = await connectInstallationDaemon(config, "container");
  } catch (error) {
    if (error instanceof DevEnvironmentConflict) throw error;
    throw new DevEnvironmentConflict(
      "The Dev container is running in Docker, but its daemon is unreachable. Stop the Dev container in Docker when its work is finished, then retry removal.",
    );
  }
  const restartDrainId = randomUUID();
  let attemptedHold = false;
  let stopped = false;
  try {
    const info = daemon.getLastServerInfoMessage();
    const expected = config.public.environments.find(
      (environment) => environment.kind === "container",
    );
    if (!expected || info?.serverId !== expected.serverId)
      throw new DevEnvironmentConflict(
        "The connected Dev daemon does not match this installation.",
      );
    const features = info.features;
    if (!features?.restartDrainObservation || !features.idleRestart)
      throw new DevEnvironmentConflict(
        "Stop the Dev container before removing it. This daemon cannot verify an idle hold.",
      );
    const inspect = async () =>
      (await daemon.restartServer(undefined, undefined, { idleMode: "inspect", timeout: 5000 }))
        .impact;
    const before = await inspect();
    if (!before || before.restartDrainId !== null || before.pendingStarts || before.agents.length)
      throw new DevEnvironmentConflict(
        "Dev is working or already held. Retry after its work finishes.",
      );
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
      held.agents.length
    )
      throw new DevEnvironmentConflict(
        "Dev could not confirm the idle hold. Retry after its work finishes.",
      );
    await stop();
    stopped = true;
  } finally {
    try {
      if (attemptedHold && !stopped)
        await daemon.restartServer(undefined, undefined, {
          idleMode: "cancel-drain",
          restartDrainId,
          timeout: 5000,
        });
    } finally {
      await daemon.close();
    }
  }
}
