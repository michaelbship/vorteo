// Older installations have no lifecycle record. Once the owner has made a choice,
// use the installed coordinator's own custody and identity checks even with Docker offline.
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const effectiveConfigModule =
  "packages/server/dist/server/server/execution-installation/effective-installation-config.js";

/**
 * True when the installer itself deploys this installation's Dev: it recorded the deployment
 * folder and the Docker it drives. An installation adopted from before the installer can have a
 * Dev container the installer never managed (no deployment folder in its record); the
 * coordinator treats that Dev the same way, by `deployment.containerDirectory`. Upgrade steps
 * that rebuild or recreate Dev need both values, so such a Dev is left exactly as it is.
 */
function installerManagesDev(plan) {
  return Boolean(plan.paths?.container && plan.executables?.docker);
}

/** True when the coordinator configuration has a Dev container at all. */
function configuredDev(plan) {
  try {
    return Boolean(JSON.parse(readFileSync(plan.paths.coordinatorConfig, "utf8")).container);
  } catch {
    return false;
  }
}

export async function installedDevParticipation(plan) {
  const file = path.join(plan.paths.coordinatorState, "dev-environment.json");
  try {
    lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT")
      return {
        enabled: Boolean(plan.devContainer) && installerManagesDev(plan),
        unmanaged: configuredDev(plan) && !installerManagesDev(plan),
      };
    throw error;
  }
  const raw = JSON.parse(readFileSync(plan.paths.coordinatorConfig, "utf8"));
  if (
    raw.public.installationId !== plan.installationId ||
    raw.stateDir !== plan.paths.coordinatorState
  )
    throw new Error("Dev lifecycle belongs to another installation or coordinator state directory");
  const location = path.join(plan.paths.coordinatorReleaseLink, effectiveConfigModule);
  const { effectiveInstallationConfig } = await import(pathToFileURL(location));
  const { record, config } = effectiveInstallationConfig(raw);
  return {
    enabled: Boolean(config.container) && installerManagesDev(plan),
    // A Dev the installation has and the installer leaves exactly as it is.
    unmanaged: Boolean(config.container) && !installerManagesDev(plan),
    revision: record?.revision,
    config,
  };
}
