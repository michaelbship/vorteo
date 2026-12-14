import path from "node:path";
import { projectHostOnlyConfig, type InstallationConfig } from "./config.js";
import { readDevEnvironmentRecord } from "./dev-environment-state.js";

/** Only the trusted installation lifecycle record can suspend an enrolled Dev environment. */
export function effectiveInstallationConfig(config: InstallationConfig) {
  const record = readDevEnvironmentRecord(config.stateDir, config.public.installationId);
  if (!record) return { config, record };
  const dev = config.public.environments.find((env) => env.kind === "container");
  if (dev ? dev.serverId !== record.environmentId : record.state !== "removed")
    throw new Error("The saved Dev environment does not match the installation configuration.");
  return { config: projectHostOnlyConfig(config), record };
}

/** Earlier coordinators would read the unprojected pairing and reconnect Dev. */
export function requiredDevParticipationModule(config: InstallationConfig, nextRelease: string) {
  return readDevEnvironmentRecord(config.stateDir, config.public.installationId)
    ? path.join(
        nextRelease,
        "packages/server/dist/server/server/execution-installation/effective-installation-config.js",
      )
    : null;
}
