// The session host runs through the Host's release link, beside the Host daemon. While its
// launchd job is installed, the engine must not select a Host release without it: that
// release's daemon knows nothing about hosted sessions and would start a second provider
// beside a host still running them. The coordinator applies the same rule to the releases it
// selects (packages/server/.../release-selection-guard.ts).
import { existsSync } from "node:fs";
import path from "node:path";
import { InstallerError } from "./primitives.mjs";

/** Where a built release carries the session host (session-host/host-files.ts). */
export const SESSION_HOST_ENTRYPOINT = "packages/server/dist/scripts/session-host-entrypoint.js";

/** The coordinator's session host job for this installation (session-host-job.ts). */
export function sessionHostService(plan) {
  return `${plan.services.coordinator.replace(/\.installation$/, "")}.session-host`;
}

/**
 * Throws before a Host release is selected when the session host job is installed and
 * `release` cannot run it. The job counts as installed when its file exists or the service
 * manager has it loaded, as uninstall decides. Removing the job needs durable sessions off and
 * no hosted session, so an older release never meets a live host.
 */
export async function assertSessionHostRelease({ plan, manager }, release) {
  if (!manager.file) return;
  const service = sessionHostService(plan);
  if (!existsSync(manager.file(service)) && !(await manager.isRegistered(service))) return;
  if (existsSync(path.join(release, SESSION_HOST_ENTRYPOINT))) return;
  throw new InstallerError(
    `Release ${path.basename(release)} has no session host, and this installation's session host job is installed.`,
    "Turn durable sessions off, wait until the session host runs no sessions, remove the session host job in Installation controls, then run the installer again.",
  );
}
