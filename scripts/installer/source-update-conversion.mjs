// What converting an installation from Host source updates to the standard installer layout
// depends on, read from the machine itself, and the two files the conversion rewrites.
// upgrade.mjs asks before it plans and again before it stops anything: every answer here is
// either handled or a refusal that names the file and the value, since these installations
// were set up by hand and differ from one another.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { hostClientFile } from "./coordinator-config.mjs";
import { COORDINATOR_ENTRYPOINT, SUPERVISOR_ENTRYPOINT, WEB_DIST } from "./host-installation.mjs";

const PLUTIL = "/usr/bin/plutil";
const LAUNCHCTL = "/bin/launchctl";

/** packages/server/scripts/managed-release.ts: with both set, the supervisor starts only a
 * release inside the root that carries a source update receipt. */
const MANAGED_LINK = "PASEO_MANAGED_RELEASE_LINK";
const MANAGED_ROOT = "PASEO_MANAGED_RELEASE_ROOT";
const RELEASE_SEALS = "VORTEO_RELEASE_SEALS";
/** Names the Host's installation client. Without it and without the managed variables, the
 * supervisor and worker rename their processes (supervisor-entrypoint.ts, daemon-worker.ts),
 * and the coordinator can no longer match the worker by its arguments (observeHostWorker). */
const CLIENT_CONFIG = "VORTEO_INSTALLATION_CLIENT_CONFIG";

const REPORT = "Report this message; the installation was not changed.";

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A launchd agent's definition as plutil reads it, or null when it cannot. */
async function plistJson(context, file) {
  try {
    const value = JSON.parse(await context.run(PLUTIL, ["-convert", "json", "-o", "-", file]));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The arguments, environment and definition file of a loaded launchd job, from the top-level
 * records of `launchctl print`: null when no job is loaded under the label, and `unreadable`
 * when the output does not have the one arguments record this reads.
 */
async function loadedJob(context, service) {
  let output;
  try {
    output = await context.run(LAUNCHCTL, ["print", service]);
  } catch {
    return null;
  }
  const block = (name) =>
    [...output.matchAll(new RegExp(`^\\t${name} = \\{\\n([\\s\\S]*?)^\\t\\}$`, "gm"))].map(
      (match) => match[1].split("\n").filter((line) => line.trim()),
    );
  const args = block("arguments");
  const environments = block("environment");
  if (args.length !== 1 || environments.length > 1) return { unreadable: true };
  const environment = {};
  for (const line of environments[0] ?? []) {
    const separator = line.indexOf(" => ");
    if (separator < 0) return { unreadable: true };
    environment[line.slice(0, separator).trim()] = line.slice(separator + 4);
  }
  return {
    file: /^\tpath = (.+)$/m.exec(output)?.[1] ?? null,
    arguments: args[0].map((line) => line.trim()),
    environment,
  };
}

/** Why the job launchd has loaded is not the one its file describes, or null. */
async function loadedJobRefusal(context, { service, file, definition }) {
  const loaded = await loadedJob(context, service);
  if (!loaded) return null;
  const reload = `Load the file as it is (launchctl bootout ${service}, then launchctl bootstrap ${service.split("/").slice(0, 2).join("/")} ${file}) or correct the file, then rerun the installer.`;
  if (loaded.unreadable)
    return [`the arguments of the loaded job ${service} cannot be read from launchctl print.`];
  if (loaded.file !== file)
    return [`the loaded job ${service} was loaded from ${loaded.file}, not ${file}.`, reload];
  if (!isDeepStrictEqual(loaded.arguments, definition.ProgramArguments))
    return [
      `the loaded job ${service} runs ${JSON.stringify(loaded.arguments)}, and ${file} names ${JSON.stringify(definition.ProgramArguments)}.`,
      reload,
    ];
  const variable = Object.entries(definition.EnvironmentVariables ?? {}).find(
    ([name, value]) => loaded.environment[name] !== value,
  );
  if (variable)
    return [
      `the loaded job ${service} has ${variable[0]} set to ${loaded.environment[variable[0]]}, and ${file} sets it to ${variable[1]}.`,
      reload,
    ];
  const extra = [MANAGED_LINK, MANAGED_ROOT, RELEASE_SEALS].find(
    (name) => name in loaded.environment && !(name in (definition.EnvironmentVariables ?? {})),
  );
  return extra
    ? [`the loaded job ${service} sets ${extra}, which ${file} does not.`, reload]
    : null;
}

/** Adoption recorded the source updates' link as the Host's release link. */
function linkRefusal({ paths, config, oldLink, newLink }) {
  if (config.deployment?.hostReleaseLink !== oldLink || paths.hostReleaseLink !== oldLink)
    return [
      `${paths.coordinatorConfig} selects Host releases through ${oldLink} (sourceUpdates.currentReleaseLink), but deployment.hostReleaseLink is ${config.deployment?.hostReleaseLink} and the installer recorded ${paths.hostReleaseLink}.`,
    ];
  if (config.deployment?.coordinator?.releaseLink !== paths.coordinatorReleaseLink)
    return [
      `${paths.coordinatorConfig} names ${config.deployment?.coordinator?.releaseLink} as deployment.coordinator.releaseLink, and the installer recorded ${paths.coordinatorReleaseLink}.`,
    ];
  // The standard link sits beside the releases the installer builds.
  if (path.dirname(newLink) !== path.join(paths.host, "releases"))
    return [
      `the coordinator's release link ${paths.coordinatorReleaseLink} is not in ${path.join(paths.host, "releases")}, where the installer builds releases.`,
    ];
  if (newLink === oldLink) return null;
  let target = null;
  try {
    lstatSync(newLink);
    target = lstatSync(newLink).isSymbolicLink() ? readlinkSync(newLink) : "a file or folder";
  } catch {
    return null;
  }
  return [
    `${newLink}, the standard Host release link, already exists (${target}) although the Host runs through ${oldLink}.`,
    `Move ${newLink} aside if nothing uses it, then rerun the installer.`,
  ];
}

/** Both definitions as parsed, with the exact arguments each service must start with. */
async function serviceRefusal(context, facts) {
  const { paths, oldLink, files } = facts;
  for (const role of ["host", "coordinator"]) {
    const definition = await plistJson(context, files[role]);
    const args = definition?.ProgramArguments;
    if (!Array.isArray(args) || !args.every((item) => typeof item === "string"))
      return [`${files[role]} cannot be read as a launchd agent with ProgramArguments.`];
    const environment = definition.EnvironmentVariables ?? {};
    if (typeof environment !== "object" || Array.isArray(environment))
      return [`${files[role]} has no readable EnvironmentVariables.`];
    facts[role] = definition;
  }
  const supervisor = path.join(oldLink, SUPERVISOR_ENTRYPOINT);
  const hostArgs = facts.host.ProgramArguments;
  if (hostArgs.filter((item) => item === supervisor).length !== 1)
    return [
      `the Host service file ${files.host} starts ${JSON.stringify(hostArgs)}, which does not name ${supervisor} exactly once, so moving the release link would not move the Host.`,
    ];
  const other = [...hostArgs, ...Object.entries(facts.host.EnvironmentVariables ?? {})].find(
    (item) =>
      Array.isArray(item)
        ? ![MANAGED_LINK, MANAGED_ROOT].includes(item[0]) && String(item[1]).includes(oldLink)
        : item !== supervisor && item.includes(oldLink),
  );
  if (other)
    return [
      `the Host service file ${files.host} also names the old release link in ${JSON.stringify(other)}, which the installer does not know how to move.`,
    ];
  const coordinatorArgs = facts.coordinator.ProgramArguments;
  const entrypoint = path.join(paths.coordinatorReleaseLink, COORDINATOR_ENTRYPOINT);
  if (!coordinatorArgs.includes(entrypoint))
    return [
      `the coordinator service file ${files.coordinator} starts ${JSON.stringify(coordinatorArgs)}, which does not name ${entrypoint}, so moving the release link would not move the coordinator.`,
    ];
  // A coordinator updated through a reviewed plan runs a configuration pinned in the plan's folder.
  if (!coordinatorArgs.includes(paths.coordinatorConfig))
    return [
      `the coordinator service file ${files.coordinator} starts ${JSON.stringify(coordinatorArgs)}, which does not read ${paths.coordinatorConfig}, the configuration the installer would convert.`,
    ];
  return null;
}

/** Sealed releases are checked against seals the installer's builds do not carry. */
function sealRefusal({ paths, config, files, host, coordinator }) {
  const sealed = [
    [RELEASE_SEALS in (host.EnvironmentVariables ?? {}), `${RELEASE_SEALS} in ${files.host}`],
    [
      RELEASE_SEALS in (coordinator.EnvironmentVariables ?? {}),
      `${RELEASE_SEALS} in ${files.coordinator}`,
    ],
    [Boolean(config.releaseSeals), `releaseSeals in ${paths.coordinatorConfig}`],
  ].find(([on]) => on);
  return sealed
    ? [
        `release seals are on (${sealed[1]}).`,
        "Turn release seals off in Installation controls, then rerun the installer.",
      ]
    : null;
}

/** The managed release selection goes only when both variables name the configured paths. */
function managedLauncherRefusal({ files, host, oldLink, updates }) {
  const environment = host.EnvironmentVariables ?? {};
  const expected = { [MANAGED_LINK]: oldLink, [MANAGED_ROOT]: updates.releaseRoot };
  const set = Object.keys(expected).filter((name) => name in environment);
  if (!set.length) return null;
  const wrong = Object.entries(expected).find(([name, value]) => environment[name] !== value);
  return wrong
    ? [
        `${files.host} sets ${wrong[0]} to ${environment[wrong[0]]}, not ${wrong[1]} as the coordinator configuration names it.`,
      ]
    : null;
}

/**
 * The installation client file the converted Host launcher must name, when the launcher does
 * not name one yet. Only the standard file, and only when its token is the one the coordinator
 * accepts from Host agents, is added; anything else is refused.
 */
function clientConfigRefusal(facts) {
  const { plan, config, files, host } = facts;
  if (CLIENT_CONFIG in (host.EnvironmentVariables ?? {})) return null;
  const file = hostClientFile(plan);
  const token = readJson(file)?.token;
  if (typeof token !== "string" || sha256(token) !== config.hostAgentTokenHash)
    return [
      `${files.host} does not set ${CLIENT_CONFIG}, and ${file} is not this installation's Host client (its token is not the one hostAgentTokenHash in ${plan.paths.coordinatorConfig} accepts). Without that variable the converted Host renames its processes, and the coordinator could not verify it after later upgrades.`,
    ];
  facts.clientConfig = file;
  return null;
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
 * A maintenance enrollment whose first Host replacement has not finished, or finished with a
 * continuation still recorded. The coordinator checks it before every pass of its restart
 * queue (maintenance/host-supervisor-activation.ts reconcileInitialHostActivation) against a
 * Host that selects managed releases, and a check that cannot be settled stops the queue.
 */
function enrollmentRefusal({ paths }) {
  const file = path.join(paths.coordinatorState, "maintenance-enrollment.json");
  if (!existsSync(file)) return null;
  const state = readJson(file);
  if (!state || typeof state !== "object")
    return [`the maintenance enrollment in ${file} cannot be read.`];
  if (state.status === "absent") return null;
  const steps = state.grant?.manifest?.steps;
  const progress = state.activation?.steps;
  if (!Array.isArray(steps) || !Array.isArray(progress))
    return [`the maintenance enrollment in ${file} cannot be read.`];
  const open = steps
    .filter((step) => step?.target === "host" && step.operation === "replacement")
    .find(
      (step) =>
        progress.find((entry) => entry?.id === step.id)?.status !== "succeeded" ||
        (state.activation.hostContinuations ?? []).some((entry) => entry?.stepId === step.id),
    );
  return open
    ? [
        `the maintenance enrollment in ${file} has a Host replacement (step ${open.id}) that is not settled.`,
        "Finish or revoke that enrollment in Installation controls, then rerun the installer.",
      ]
    : null;
}

/**
 * Null for an installation without Host source updates. Otherwise what its conversion will
 * change, or `refusal` with the reason and fix when anything it depends on is not as expected.
 * Reads files and asks plutil and launchctl only; changes nothing.
 * @param {{plan: object, manager: object, context: object}} input the installer's own plan of
 *   the installation, its service manager and the context that runs commands
 */
export async function inspectSourceUpdateConversion({ plan, manager, context }) {
  const { paths, services } = plan;
  const config = readJson(paths.coordinatorConfig);
  const updates = config?.sourceUpdates;
  if (!updates) return null;
  const oldLink = updates.currentReleaseLink;
  const newLink = path.join(path.dirname(paths.coordinatorReleaseLink), "host-current");
  const facts = { plan, paths, config, updates, oldLink, newLink, manager };
  let refusal = linkRefusal(facts);
  // A systemd unit quotes and continues its command line in ways this does not parse.
  if (!refusal && manager.kind !== "launchd")
    refusal = [
      "its services are not launchd agents, the only definitions the installer converts.",
      "Upgrade it from Settings, Installation, in the Vorteo interface.",
    ];
  if (!refusal) {
    facts.files = {
      host: manager.file(services.host),
      coordinator: manager.file(services.coordinator),
    };
    refusal =
      (await serviceRefusal(context, facts)) ??
      sealRefusal(facts) ??
      managedLauncherRefusal(facts) ??
      clientConfigRefusal(facts);
  }
  for (const role of refusal ? [] : ["host", "coordinator"])
    refusal ??= await loadedJobRefusal(context, {
      service: manager.service(services[role]),
      file: facts.files[role],
      definition: facts[role],
    });
  refusal ??=
    (await sessionHostRefusal(facts)) ?? pendingUpdateRefusal(facts) ?? enrollmentRefusal(facts);
  if (refusal)
    return {
      refusal: {
        reason: `This installation uses Host source updates and cannot be converted to the standard layout: ${refusal[0]}`,
        fix: refusal[1] ?? REPORT,
      },
    };
  return {
    oldLink,
    newLink,
    webDirectory: updates.webDirectory,
    releaseRoot: updates.releaseRoot,
    hostServiceFile: facts.files.host,
    managedLauncher: MANAGED_LINK in (facts.host.EnvironmentVariables ?? {}),
    ...(facts.clientConfig ? { clientConfig: facts.clientConfig } : {}),
    backups: path.join(paths.state, "conversion"),
  };
}

/**
 * Writes the converted Host launcher to `target`, a copy of `source` that plutil edits, and
 * returns its bytes. The supervisor starts through the standard link, the managed release
 * selection goes, and the installation client is named when the plan found it missing.
 * Throws unless plutil then reads back exactly the definition expected, so an edit plutil
 * applies another way never reaches the service file.
 */
export async function writeConvertedHostService(context, facts, { source, target }) {
  const before = await plistJson(context, source);
  if (!before) throw new Error(`${source} can no longer be read as a launchd agent`);
  const environment = { ...before.EnvironmentVariables };
  const removed = [MANAGED_LINK, MANAGED_ROOT].filter((name) => name in environment);
  for (const name of removed) delete environment[name];
  if (facts.clientConfig) environment[CLIENT_CONFIG] = facts.clientConfig;
  const expected = {
    ...before,
    ProgramArguments: before.ProgramArguments.map((item) =>
      item === path.join(facts.oldLink, SUPERVISOR_ENTRYPOINT)
        ? path.join(facts.newLink, SUPERVISOR_ENTRYPOINT)
        : item,
    ),
    ...(before.EnvironmentVariables || facts.clientConfig
      ? { EnvironmentVariables: environment }
      : {}),
  };
  copyFileSync(source, target);
  // The whole array: with an index, plutil -replace inserts beside the element instead.
  await context.run(PLUTIL, [
    "-replace",
    "ProgramArguments",
    "-json",
    JSON.stringify(expected.ProgramArguments),
    target,
  ]);
  if (expected.EnvironmentVariables)
    await context.run(PLUTIL, [
      "-replace",
      "EnvironmentVariables",
      "-json",
      JSON.stringify(expected.EnvironmentVariables),
      target,
    ]);
  const after = await plistJson(context, target);
  if (!isDeepStrictEqual(after, expected))
    throw new Error(`plutil did not write the expected Host launcher to ${target}`);
  return readFileSync(target);
}

/**
 * The coordinator configuration of the standard layout, from one with Host source updates:
 * - `sourceUpdates` goes, which makes the installer engine the Host's upgrade path
 *   (release-upgrade-runtime.ts directHostUpgrades);
 * - `deployment.hostReleaseLink` and `host.startupValidation.entrypoint` name the standard
 *   link, beside the releases the installer builds, where source upgrade rollback, Lab
 *   releases and the live checkout look for them;
 * - `webDistDir` names the interface inside the coordinator's release, through its link, as a
 *   new installation's does (coordinator-config.mjs);
 * - `host.launcherUpdate` goes: it names a launcher that selects managed releases, and applies
 *   only with Host source updates (daemon.ts hostLauncherTarget).
 */
export function convertedCoordinatorConfig(config, { newLink, coordinatorReleaseLink }) {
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
              entrypoint: path.join(newLink, SUPERVISOR_ENTRYPOINT),
            },
          }
        : {}),
    },
    deployment: { ...config.deployment, hostReleaseLink: newLink },
    webDistDir: path.join(coordinatorReleaseLink, WEB_DIST),
  };
}

/**
 * `current`, a converted configuration something saved again since, with exactly the fields
 * convertedCoordinatorConfig changed put back from `original`. Every other change stays.
 */
export function revertedCoordinatorConfig(current, original) {
  const { launcherUpdate: _dropped, ...host } = current.host ?? {};
  return {
    ...current,
    sourceUpdates: original.sourceUpdates,
    host: {
      ...host,
      ...(original.host?.startupValidation
        ? {
            startupValidation: {
              ...host.startupValidation,
              entrypoint: original.host.startupValidation.entrypoint,
            },
          }
        : {}),
      ...(original.host?.launcherUpdate ? { launcherUpdate: original.host.launcherUpdate } : {}),
    },
    deployment: { ...current.deployment, hostReleaseLink: original.deployment.hostReleaseLink },
    webDistDir: original.webDistDir,
  };
}
