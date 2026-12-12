// Older installations have no lifecycle record. Once the owner has made a choice,
// use the installed coordinator's own custody and identity checks even with Docker offline.
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const effectiveConfigModule =
  "packages/server/dist/server/server/execution-installation/effective-installation-config.js";

export async function installedDevParticipation(plan) {
  const file = path.join(plan.paths.coordinatorState, "dev-environment.json");
  try {
    lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return { enabled: Boolean(plan.devContainer) };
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
  return { enabled: Boolean(config.container), revision: record?.revision, config };
}
