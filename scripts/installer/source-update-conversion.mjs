// What converting an installation from Host source updates to the standard installer layout
// depends on, read from the machine itself. upgrade.mjs asks before it plans and again before
// it switches anything: every answer here is either handled or a refusal that names the file
// and the value, since these installations were set up by hand and differ from one another.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { COORDINATOR_ENTRYPOINT, SUPERVISOR_ENTRYPOINT, WEB_DIST } from "./host-installation.mjs";

/** packages/server/scripts/managed-release.ts: with both set, the supervisor starts only a
 * release inside the root that carries a source update receipt. */
const MANAGED_LINK = "PASEO_MANAGED_RELEASE_LINK";
const MANAGED_ROOT = "PASEO_MANAGED_RELEASE_ROOT";
const RELEASE_SEALS = "VORTEO_RELEASE_SEALS";

const REPORT = "Report this message; the installation was not changed.";

function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One launchd environment entry, as the plist holds it. */
const plistEntry = (name) =>
  new RegExp(`<key>${escapeRegExp(name)}</key>\\s*<string>([^<]*)</string>\\s*`, "g");

/**
 * Why the Host launcher's managed release selection cannot be removed, or null. Only the form
 * this file can edit exactly is accepted: one launchd entry per variable, naming the configured
 * link and release root.
 */
function managedLauncherRefusal(manager, file, text, expected) {
  if (manager.kind !== "launchd")
    return `${file} sets ${MANAGED_LINK} or ${MANAGED_ROOT}, which the installer removes only from a launchd agent.`;
  for (const [name, value] of Object.entries(expected)) {
    const entries = [...text.matchAll(plistEntry(name))];
    if (entries.length !== 1 || text.split(name).length !== 2)
      return `${file} does not set ${name} in exactly one <key>, <string> pair.`;
    if (entries[0][1] !== value)
      return `${file} sets ${name} to ${entries[0][1]}, not ${value} as the coordinator configuration names it.`;
  }
  return null;
}

/** The Host launcher without its managed release selection (see managedLauncherRefusal). */
export function unmanagedLauncher(text) {
  return text.replace(plistEntry(MANAGED_LINK), "").replace(plistEntry(MANAGED_ROOT), "");
}

/** Adoption recorded the source updates' link as the Host's release link. The Host keeps it. */
function linkRefusal({ paths, config, link }) {
  if (config.deployment?.hostReleaseLink !== link || paths.hostReleaseLink !== link)
    return [
      `${paths.coordinatorConfig} selects Host releases through ${link} (sourceUpdates.currentReleaseLink), but deployment.hostReleaseLink is ${config.deployment?.hostReleaseLink} and the installer recorded ${paths.hostReleaseLink}.`,
    ];
  if (config.deployment?.coordinator?.releaseLink !== paths.coordinatorReleaseLink)
    return [
      `${paths.coordinatorConfig} names ${config.deployment?.coordinator?.releaseLink} as deployment.coordinator.releaseLink, and the installer recorded ${paths.coordinatorReleaseLink}.`,
    ];
  return null;
}

/** Both services must start through their links, and the coordinator must read this file. */
function serviceRefusal({ paths, link, files, host, coordinator }) {
  const supervisor = path.join(link, SUPERVISOR_ENTRYPOINT);
  if (!host?.includes(supervisor))
    return [
      `the Host service file ${files.host} does not start ${supervisor}, so moving the release link would not move the Host.`,
    ];
  const entrypoint = path.join(paths.coordinatorReleaseLink, COORDINATOR_ENTRYPOINT);
  if (!coordinator?.includes(entrypoint))
    return [
      `the coordinator service file ${files.coordinator} does not start ${entrypoint}, so moving the release link would not move the coordinator.`,
    ];
  // A coordinator updated through a reviewed plan runs a configuration pinned in the plan's folder.
  if (!coordinator.includes(paths.coordinatorConfig))
    return [
      `the coordinator service file ${files.coordinator} does not read ${paths.coordinatorConfig}, the configuration the installer would convert.`,
    ];
  return null;
}

/** Sealed releases are checked against seals the installer's builds do not carry. */
function sealRefusal({ paths, config, files, host, coordinator }) {
  const sealed = [
    [host.includes(RELEASE_SEALS), `${RELEASE_SEALS} in ${files.host}`],
    [coordinator.includes(RELEASE_SEALS), `${RELEASE_SEALS} in ${files.coordinator}`],
    [Boolean(config.releaseSeals), `releaseSeals in ${paths.coordinatorConfig}`],
  ].find(([on]) => on);
  return sealed
    ? [
        `release seals are on (${sealed[1]}).`,
        "Turn release seals off in Installation controls, then rerun the installer.",
      ]
    : null;
}

/** Only a coordinator with Host source updates owns the session host's job (main.ts). */
async function sessionHostRefusal({ config, manager }) {
  const label = `local.vorteo.${config.public?.installationId}.session-host`;
  if (!(await manager.isRegistered(label)) && !existsSync(manager.file(label))) return null;
  return [
    `the session host job ${label} (${manager.file(label)}) keeps provider sessions running, and the converted coordinator would no longer manage it.`,
    "Remove the session host job in Installation controls, then rerun the installer.",
  ];
}

/** A Host source update still in the restart queue could never install afterwards. */
function pendingUpdateRefusal({ paths }) {
  const file = path.join(paths.coordinatorState, "restart-jobs.json");
  if (!existsSync(file)) return null;
  const jobs = readJson(file);
  if (!Array.isArray(jobs)) return [`the restart queue in ${file} cannot be read.`];
  const update = jobs.find(
    (job) =>
      job?.target === "host" &&
      job.update &&
      ["pending", "approved", "running"].includes(job.status),
  );
  return update
    ? [
        `a Host source update (request ${update.id}) is ${update.status}.`,
        "Let it finish, or reject or cancel it in Installation controls, then rerun the installer.",
      ]
    : null;
}

/**
 * Null for an installation without Host source updates. Otherwise what its conversion will
 * change, or `refusal` with the reason and fix when anything it depends on is not as expected.
 * Reads files and asks the service manager only; changes nothing.
 * @param {{plan: object, manager: object}} input the installer's own plan of the installation
 *   and its service manager
 */
export async function inspectSourceUpdateConversion({ plan, manager }) {
  const { paths, services } = plan;
  const config = readJson(paths.coordinatorConfig);
  const updates = config?.sourceUpdates;
  if (!updates) return null;
  const link = updates.currentReleaseLink;
  const facts = { paths, config, link, manager };
  let refusal = linkRefusal(facts);
  if (!refusal && !manager.file)
    refusal = ["its services are not launchd agents or systemd units the installer can read."];
  if (!refusal) {
    facts.files = {
      host: manager.file(services.host),
      coordinator: manager.file(services.coordinator),
    };
    facts.host = readText(facts.files.host);
    facts.coordinator = readText(facts.files.coordinator);
    refusal = serviceRefusal(facts) ?? sealRefusal(facts);
  }
  const managedLauncher =
    !refusal && (facts.host.includes(MANAGED_LINK) || facts.host.includes(MANAGED_ROOT));
  if (managedLauncher) {
    const reason = managedLauncherRefusal(manager, facts.files.host, facts.host, {
      [MANAGED_LINK]: link,
      [MANAGED_ROOT]: updates.releaseRoot,
    });
    if (reason) refusal = [reason];
  }
  refusal ??= (await sessionHostRefusal(facts)) ?? pendingUpdateRefusal(facts);
  if (refusal)
    return {
      refusal: {
        reason: `This installation uses Host source updates and cannot be converted to the standard layout: ${refusal[0]}`,
        fix: refusal[1] ?? REPORT,
      },
    };
  return {
    webDirectory: updates.webDirectory,
    releaseRoot: updates.releaseRoot,
    hostServiceFile: facts.files.host,
    managedLauncher,
    configBackup: `${paths.coordinatorConfig}.before-conversion`,
    backups: path.join(paths.state, "conversion"),
  };
}

/**
 * The coordinator configuration of the standard layout, from one with Host source updates:
 * - `sourceUpdates` goes, which makes the installer engine the Host's upgrade path
 *   (release-upgrade-runtime.ts directHostUpgrades);
 * - `webDistDir` names the interface inside the coordinator's release, through its link, as a
 *   new installation's does (coordinator-config.mjs);
 * - `host.startupValidation.entrypoint` names the supervisor through the Host's link. The
 *   configuration reader already required exactly that path, so this states it again;
 * - `host.launcherUpdate` goes: it names a launcher that selects managed releases, and applies
 *   only with Host source updates (daemon.ts hostLauncherTarget).
 * Everything else, `deployment.hostReleaseLink` included, stays as adoption wrote it.
 */
export function convertedCoordinatorConfig(config, plan) {
  const { sourceUpdates: _sourceUpdates, ...rest } = config;
  const { launcherUpdate: _launcherUpdate, ...host } = config.host ?? {};
  return {
    ...rest,
    host: {
      ...host,
      ...(host.startupValidation
        ? {
            startupValidation: {
              ...host.startupValidation,
              entrypoint: path.join(plan.paths.hostReleaseLink, SUPERVISOR_ENTRYPOINT),
            },
          }
        : {}),
    },
    webDistDir: path.join(plan.paths.coordinatorReleaseLink, WEB_DIST),
  };
}
