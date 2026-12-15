import type {
  DevEnvironmentChange,
  DevEnvironmentStatus,
} from "@getpaseo/protocol/dev-environment";
import type { InstallationConfig } from "./config.js";
import { createDevEnvironmentActivation } from "./dev-environment-activation.js";
import { createDevEnvironmentLifecycle } from "./dev-environment-lifecycle.js";
import { withIdleDevContainer, type DevIdleHoldInfo } from "./dev-environment-idle.js";
import { RestartRequestError } from "./restarts.js";

export function createDevEnvironmentManagement(input: {
  config: InstallationConfig;
  configFile: string | undefined;
  conflict: () => string | null;
  assertIdle: () => void;
}) {
  if (!input.configFile || !process.getuid) return undefined;
  const runningDev = Boolean(input.config.container);
  const activation = createDevEnvironmentActivation(input.config, { conflict: input.conflict });
  let changing = false;
  let reloadRequired = false;
  let currentHold: DevIdleHoldInfo | null = null;
  const lifecycle = createDevEnvironmentLifecycle({
    configFile: input.configFile,
    assertIdle: async (expectedDev) => {
      try {
        await activation.preflight(expectedDev);
      } catch (error) {
        throw new RestartRequestError(
          error instanceof Error ? error.message : "Dev activation is unavailable.",
        );
      }
      input.assertIdle();
    },
    withIdleContainer: (config, containerId, action, holdOptions) =>
      withIdleDevContainer(config, containerId, action, {
        ...holdOptions,
        onHoldAcquired: (hold) => {
          currentHold = hold;
          holdOptions?.onHoldAcquired?.(hold);
        },
        onHoldReleased: () => {
          currentHold = null;
          holdOptions?.onHoldReleased?.();
        },
      }),
    activateConfig: async () => {
      const enabled = lifecycle.status().state === "active";
      reloadRequired = enabled !== runningDev;
      if (reloadRequired) {
        try {
          await activation.activate(enabled);
        } catch (error) {
          throw new RestartRequestError(
            error instanceof Error ? error.message : "Retry the pending Dev activation.",
          );
        }
      }
    },
  });

  async function status(): Promise<DevEnvironmentStatus> {
    const saved = await lifecycle.liveStatus();
    const activationPending = (saved.state === "active") !== runningDev;
    return {
      ...saved,
      activationPending,
      detail: activationPending
        ? (activation.detail() ?? "Waiting for the coordinator to apply the environment change.")
        : saved.detail,
    };
  }
  return {
    status,
    activeHold: () => currentHold,
    busy: () => changing || activation.busy(),
    fenced: () => changing || reloadRequired || activation.busy(),
    async change(request: DevEnvironmentChange): Promise<DevEnvironmentStatus> {
      if (changing || activation.busy())
        throw new RestartRequestError("A Dev environment change is already in progress.");
      changing = true;
      try {
        await lifecycle.transition(request);
        return status();
      } finally {
        changing = false;
        reloadRequired = (lifecycle.status().state === "active") !== runningDev;
      }
    },
  };
}

/** Keep health and owner recovery available until the replacement coordinator is serving. */
export function allowDevChangeRequest(method: string, path: string): boolean {
  if (path === "/api/installation/health" && method === "GET") return true;
  if (!path.startsWith("/api/installation/")) return true;
  return [
    "/api/installation/owner/session",
    "/api/installation/owner/unlock",
    "/api/installation/owner/lock",
    "/api/installation/owner/dev-environment/query",
    "/api/installation/owner/dev-environment/change",
    "/api/installation/owner/restarts/query",
    "/api/installation/owner/restarts/impact",
  ].includes(path);
}
