// Refreshes installed native Host companion artifacts (native preview broker consumers
// and Host installation-maintenance skill) from the selected release whenever a Host
// upgrade completes, and says what happened to every broker it found. Nothing it leaves
// alone is left out of the summary.
//
// Coordinator broker pins (`previewBrokerDeployment`, `previewBroker`) are never edited
// here. `previewBroker` always holds its brokers: the coordinator checks the installed
// files against its digests on the serving path. `previewBrokerDeployment` holds only
// while it is live: its worker sits inside a release
// the installation still anchors, the installed Host release or the running coordinator
// release (coordinator-broker-settings.ts anchoredReleases). A pin whose code left those
// releases cannot be exercised again, once its 24 hour participant scope lapses, without
// a new reviewed setting, and that review refuses such code. It no longer governs the
// broker's files. The record itself, with its allowlisted roots, bindings and scope path,
// stays: the next reviewed setting is checked against it (requireEqual refuses when the
// installation records none).
//
// The refresher never touches ledgers, allowlists or scope files, and changes
// host-config.json only to repoint a daemon CLI path the installation abandoned, and
// never on a broker a channel rebind fenced (refresh_broker_consumers.py
// _repointed_cli_command, _repoint_refusal). It fails closed when coordinator
// config is unreadable, refuses cross-installation or downgrade overwrites, and never
// throws out of a Host upgrade.
import { execFile, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { AGENT_SCRIPT, INSTALLATION_SKILL, renderSkill } from "../installer/host-installation.mjs";
import { privateWrite, shellQuote } from "../installer/primitives.mjs";

const execFileAsync = promisify(execFile);

const BROKER_REFRESHER = path.join("docker", "tailscale", "refresh_broker_consumers.py");
const TAILSCALE_SOURCE = path.join("docker", "tailscale");
const JOURNAL = path.join("state", "install.json");
const SKILL_RELATIVE = path.join("skills", "installation-maintenance", "SKILL.md");
const HOST_AGENT_CONFIG = "host-agent.json";
const STATUS_FILE = "preview-status.json";
// What this release's https_broker.py publish_status reports. A refreshed broker is called
// refreshed only once its status file says so.
const BROKER_CAPABILITIES = ["retire"];
const VERIFY_TIMEOUT_MS = 30_000;
const VERIFY_POLL_MS = 500;
const DEPLOYMENT_NEXT_STEP =
  "Update it with a broker consumer deployment (request-broker-consumer-deployment in the installation-maintenance skill), which the owner approves in Installation controls.";
const PYTHON_FALLBACKS = [
  "/opt/homebrew/bin/python3",
  "/usr/local/bin/python3",
  "/usr/bin/python3",
];

function readJsonSafe(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function safeRealpath(target) {
  try {
    return realpathSync(target);
  } catch {
    return undefined;
  }
}

function firstString(values) {
  return values.find((value) => typeof value === "string" && value.length > 0);
}

function isOwnedRegularFile(file) {
  try {
    const info = lstatSync(file);
    if (info.isSymbolicLink() || !info.isFile()) return false;
    if (typeof process.getuid === "function" && info.uid !== process.getuid()) return false;
    return true;
  } catch {
    return false;
  }
}

/** The host-config.json of an installed broker folder, native or not, or null. */
function readBrokerConfig(directory) {
  if (typeof directory !== "string" || !directory) return null;
  try {
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) return null;
  } catch {
    return null;
  }
  const configFile = path.join(directory, "host-config.json");
  if (!existsSync(configFile) || !existsSync(path.join(directory, "https_broker.py"))) return null;
  const parsed = readJsonSafe(configFile);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
}

function isWithinDirectory(target, parent) {
  if (!target || !parent) return false;
  const relative = path.relative(parent, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** The coordinator's broker pins: the folders each names and the worker that runs it. */
function brokerPins(coordinatorConfig) {
  const canonical = (candidate) => safeRealpath(candidate) ?? path.resolve(candidate);
  const strings = (values) =>
    Array.isArray(values) ? values.filter((value) => typeof value === "string" && value) : [];
  const pins = [];
  const deployment = coordinatorConfig?.previewBrokerDeployment;
  if (deployment && typeof deployment === "object")
    pins.push({
      key: "previewBrokerDeployment",
      roots: strings(deployment.roots).map(canonical),
      worker: deployment.worker?.path,
    });
  const broker = coordinatorConfig?.previewBroker;
  if (broker && typeof broker === "object")
    pins.push({
      key: "previewBroker",
      roots: strings(broker.configPaths).map((file) => canonical(path.dirname(file))),
      worker: broker.worker?.path,
    });
  return pins;
}

/**
 * The releases a broker pin's code may come from: the installed Host release and the
 * running coordinator release (coordinator-broker-settings.ts anchoredReleases).
 */
function anchoredReleases({ hostReleaseLink, coordinatorReleaseLink, coordinatorConfig }) {
  const deployment = coordinatorConfig?.deployment;
  const links = [
    firstString([
      hostReleaseLink,
      deployment?.hostReleaseLink,
      coordinatorConfig?.sourceUpdates?.currentReleaseLink,
    ]),
    firstString([coordinatorReleaseLink, deployment?.coordinator?.releaseLink]),
  ];
  // Both or nothing: with one release unknown, a pin whose code is in it would read as
  // stale. `null` tells pinIsLive that nothing can be shown to be stale.
  const anchors = links.map((link) => (link ? nativeCanonical(link, true) : undefined));
  return anchors.every(Boolean) ? [...new Set(anchors)] : null;
}

/**
 * The path as the filesystem spells it, links resolved: on a case-insensitive volume a
 * differently cased spelling of the same folder must compare equal. A tail that does not
 * exist is kept as written, unless `mustExist`.
 */
function nativeCanonical(target, mustExist = false) {
  const rest = [];
  for (let current = path.resolve(target); ; ) {
    try {
      return path.join(realpathSync.native(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (mustExist || parent === current) return undefined;
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Whether the coordinator can still run this pin. Live unless the worker provably sits
 * outside every anchored release: a pin this cannot read, or an installation with a
 * release link it cannot resolve, keeps the broker held back.
 */
function pinIsLive(pin, anchors) {
  if (typeof pin.worker !== "string" || !pin.worker || anchors === null) return true;
  const worker = nativeCanonical(pin.worker);
  return worker === undefined || anchors.some((anchor) => isWithinDirectory(worker, anchor));
}

function cliCommandMatchesInstallation(cliCommand, roots) {
  if (!Array.isArray(cliCommand)) return false;
  return cliCommand.some((part) => {
    if (typeof part !== "string" || !part) return false;
    const resolvedPart = safeRealpath(part) ?? path.resolve(part);
    return roots.some(
      (root) => isWithinDirectory(part, root) || isWithinDirectory(resolvedPart, root),
    );
  });
}

function brokerBelongsToInstallation(root, brokerConfig, scope) {
  const boundaries = [scope.hostRoot, scope.installRoot].map(safeRealpath).filter(Boolean);
  const hostHomes = [scope.hostHome, scope.coordinatorHome].map(safeRealpath).filter(Boolean);
  const cliRoots = [scope.hostReleaseLink, scope.hostRoot, scope.installRoot].filter(
    (value) => typeof value === "string" && value.length > 0,
  );
  if (boundaries.length === 0 && hostHomes.length === 0 && cliRoots.length === 0) return true;
  if (boundaries.some((boundary) => isWithinDirectory(root, boundary))) return true;
  const brokerDaemonHome =
    typeof brokerConfig?.daemonHome === "string"
      ? safeRealpath(brokerConfig.daemonHome)
      : undefined;
  if (brokerDaemonHome && hostHomes.includes(brokerDaemonHome)) return true;
  return cliCommandMatchesInstallation(brokerConfig?.cliCommand, cliRoots);
}

/**
 * Installed broker folders: the one the preview channel marker names, the Host's own, and
 * every folder a coordinator pin names. Pinned folders are read so a broker the
 * installation records is reported even when this refresher does not update it.
 */
function discoverBrokerEntries({ home, hostRoot, pins }) {
  const candidates = [];
  if (home) {
    const markerFile = path.join(
      home,
      ".local",
      "share",
      "paseo-preview",
      "https",
      "installed.json",
    );
    if (isOwnedRegularFile(markerFile)) {
      const marker = readJsonSafe(markerFile);
      if (typeof marker?.deployment === "string") candidates.push(marker.deployment);
    }
  }
  if (hostRoot) candidates.push(path.join(hostRoot, "preview-broker"));
  for (const pin of pins) candidates.push(...pin.roots);

  const seen = new Set();
  const entries = [];
  for (const candidate of candidates) {
    const config = readBrokerConfig(candidate);
    if (!config) continue;
    const canonical = safeRealpath(candidate);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    entries.push({ root: canonical, config });
  }
  return entries;
}

function readReleaseVersion(release) {
  const version = readJsonSafe(path.join(release, "package.json"))?.version;
  return typeof version === "string" && version.trim() ? version.trim() : undefined;
}

function resolvePythonExecutable(python) {
  if (python && python !== "python3") return python;
  const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, "python3");
    if (existsSync(candidate)) return candidate;
  }
  for (const fallback of PYTHON_FALLBACKS) {
    if (existsSync(fallback)) return fallback;
  }
  return python ?? "python3";
}

function buildRefresherArgs({
  script,
  source,
  root,
  home,
  lockTimeoutSeconds,
  releaseVersion,
  hostReleaseLink,
  installRoot,
}) {
  const args = [
    "-I",
    "-B",
    script,
    "--source",
    source,
    "--root",
    root,
    "--lock-timeout",
    String(lockTimeoutSeconds),
  ];
  if (home) args.push("--home", home);
  if (releaseVersion) args.push("--release-version", releaseVersion);
  // Both or neither: the refresher repoints an abandoned daemon CLI path only when it
  // knows the installation's folder and the Host release link it uses now.
  if (hostReleaseLink && installRoot)
    args.push("--host-release-link", hostReleaseLink, "--install-root", installRoot);
  return args;
}

function parseRefresherOutput({ root, status, stdout, stderr, error }) {
  if (error) return { status: "failed", root, error };
  let parsed = null;
  try {
    parsed = JSON.parse((stdout ?? "").trim());
  } catch {
    parsed = null;
  }
  if (status === 0 && parsed && typeof parsed.status === "string") return parsed;
  const detail =
    parsed?.error ?? ((stderr ?? "").trim() || (stdout ?? "").trim() || `exit ${status}`);
  return { status: "failed", root, error: detail };
}

/** What the broker's status file shows, and whether it proves the refreshed code ran. */
function observeBroker(statusFile, sinceMs) {
  const status = readJsonSafe(statusFile);
  if (!status || typeof status !== "object")
    return { confirmed: false, observed: `no readable status file at ${statusFile}` };
  const published = typeof status.publishedAt === "number" ? status.publishedAt * 1000 : undefined;
  const missing = BROKER_CAPABILITIES.filter((name) => status.capabilities?.[name] !== true);
  const without = missing.length > 0 ? ` without ${missing.join(", ")}` : "";
  const when =
    published === undefined
      ? "an undated status"
      : `a status from ${new Date(published).toISOString()}`;
  if (published === undefined || published < sinceMs)
    return { confirmed: false, observed: `${when}${without}, written before the refresh` };
  return { confirmed: missing.length === 0, observed: `${when}${without}` };
}

/**
 * How to check a refresher result against the broker's own status. A broker whose files
 * changed must publish after the change, within the bounded wait. One that was already
 * current is read once, and only a status file that contradicts it is worth a warning.
 */
function verificationFor(result, plan) {
  if (result.status === "updated") {
    if (!plan.statusFile) return { settled: { status: "unavailable" } };
    return { statusFile: plan.statusFile, since: plan.startedAt, waitMs: plan.verifyTimeoutMs };
  }
  if (result.status === "up-to-date" && plan.statusFile && existsSync(plan.statusFile))
    return { statusFile: plan.statusFile, since: 0, waitMs: 0 };
  return { settled: undefined };
}

function settleVerification(result, plan, verification) {
  return {
    ...result,
    ...(plan.stalePin ? { stalePin: plan.stalePin } : {}),
    ...(verification ? { verification } : {}),
  };
}

function verdict(check, observation, startedAt) {
  if (observation.confirmed) return { status: "confirmed", observed: observation.observed };
  return {
    status: check.waitMs > 0 ? "timeout" : "not-reported",
    observed: observation.observed,
    waitedMs: Date.now() - startedAt,
  };
}

/** Blocks without spinning: the installer runs this between two synchronous steps. */
function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function verifySync(result, plan) {
  const check = verificationFor(result, plan);
  if (!check.statusFile) return settleVerification(result, plan, check.settled);
  const startedAt = Date.now();
  for (;;) {
    const observation = observeBroker(check.statusFile, check.since);
    const remaining = startedAt + check.waitMs - Date.now();
    if (observation.confirmed || remaining <= 0)
      return settleVerification(result, plan, verdict(check, observation, startedAt));
    sleepSync(Math.min(VERIFY_POLL_MS, remaining));
  }
}

async function verifyAsync(result, plan) {
  const check = verificationFor(result, plan);
  if (!check.statusFile) return settleVerification(result, plan, check.settled);
  const startedAt = Date.now();
  for (;;) {
    const observation = observeBroker(check.statusFile, check.since);
    const remaining = startedAt + check.waitMs - Date.now();
    if (observation.confirmed || remaining <= 0)
      return settleVerification(result, plan, verdict(check, observation, startedAt));
    await new Promise((resolve) => setTimeout(resolve, Math.min(VERIFY_POLL_MS, remaining)));
  }
}

function runBrokerRefresherSync(input) {
  const python = resolvePythonExecutable(input.python);
  const args = buildRefresherArgs(input);
  const plan = { ...input, startedAt: Date.now() };
  const run = spawnSync(python, args, {
    encoding: "utf8",
    timeout: Math.max(45_000, (input.lockTimeoutSeconds + 15) * 1000),
  });
  const result = parseRefresherOutput({
    root: input.root,
    status: run.status,
    stdout: run.stdout,
    stderr: run.stderr,
    error: run.error?.message,
  });
  return verifySync(result, plan);
}

async function runBrokerRefresherAsync(input) {
  const python = resolvePythonExecutable(input.python);
  const args = buildRefresherArgs(input);
  const plan = { ...input, startedAt: Date.now() };
  let result;
  try {
    const { stdout, stderr } = await execFileAsync(python, args, {
      encoding: "utf8",
      timeout: Math.max(45_000, (input.lockTimeoutSeconds + 15) * 1000),
    });
    result = parseRefresherOutput({ root: input.root, status: 0, stdout, stderr });
  } catch (error) {
    result = parseRefresherOutput({
      root: input.root,
      status: typeof error?.code === "number" ? error.code : 1,
      stdout: typeof error?.stdout === "string" ? error.stdout : "",
      stderr: typeof error?.stderr === "string" ? error.stderr : "",
      error: !error?.stdout && !error?.stderr ? error?.message : undefined,
    });
  }
  return verifyAsync(result, plan);
}

function statusFileFor(config) {
  const channel = config?.channel;
  return typeof channel === "string" && path.isAbsolute(channel)
    ? path.join(channel, STATUS_FILE)
    : undefined;
}

/** Why this broker is not handed to the native refresher, or null when it is. */
function leftAlone({ root, config }, { naming, anchors, scope }) {
  // First, so a Dev broker listed beside the native one in the same pin never holds
  // the native broker back and is never handed to the native refresher.
  if (config.runtime !== "native")
    return {
      status: "skipped-legacy-dev",
      root,
      ...(typeof config.container === "string" ? { container: config.container } : {}),
      reason: "Serves the legacy Dev container; it is retired with the Dev container",
    };
  // `previewBroker` pins the digests of the consumer files themselves, and the coordinator
  // reads the installed files against them when the owner releases a stopped preview
  // (server.ts) and on a channel rebind (preview-broker-executor.ts). Replacing them
  // would trade an old broker for a refused release, so that pin holds whatever release
  // its code is in. `previewBrokerDeployment` pins only the code that deploys, never the
  // deployed files, so it holds while live.
  const holding =
    naming.find((pin) => pin.key === "previewBroker") ??
    naming.find((pin) => pinIsLive(pin, anchors));
  if (holding)
    return {
      status: "skipped-pinned",
      root,
      pin: holding.key,
      stale: !pinIsLive(holding, anchors),
      ...(typeof holding.worker === "string" ? { worker: holding.worker } : {}),
      reason: "Managed by pinned coordinator preview broker configuration",
    };
  if (!brokerBelongsToInstallation(root, config, scope))
    return {
      status: "skipped-other-installation",
      root,
      reason: "Preview broker belongs to another installation",
    };
  return null;
}

function planBrokerRefreshes(options) {
  const {
    release,
    home = os.homedir(),
    hostRoot,
    installRoot,
    hostHome,
    hostReleaseLink,
    coordinatorReleaseLink,
    coordinatorConfig,
    coordinatorConfigUnreadable = false,
  } = options;
  const script = path.join(release, BROKER_REFRESHER);
  const source = path.join(release, TAILSCALE_SOURCE);
  if (!existsSync(script) || !existsSync(source)) return { plans: [], results: [] };

  const pins = coordinatorConfigUnreadable ? [] : brokerPins(coordinatorConfig);
  const entries = discoverBrokerEntries({ home, hostRoot, pins });
  if (entries.length === 0) return { plans: [], results: [] };

  if (coordinatorConfigUnreadable) {
    return {
      plans: [],
      results: entries.map(({ root }) => ({
        status: "skipped-unreadable-config",
        root,
        reason:
          "Coordinator configuration could not be read; skipping broker refresh to preserve pins",
      })),
    };
  }

  const anchors = anchoredReleases({ hostReleaseLink, coordinatorReleaseLink, coordinatorConfig });
  const releaseVersion = options.releaseVersion ?? readReleaseVersion(release);
  const verifyTimeoutMs = Math.max(0, Number(options.verifyTimeoutMs ?? VERIFY_TIMEOUT_MS) || 0);
  const scope = {
    hostRoot,
    installRoot,
    hostHome,
    hostReleaseLink,
    coordinatorHome: coordinatorConfig?.host?.startupValidation?.home,
  };
  const plans = [];
  const results = [];
  for (const { root, config } of entries) {
    const naming = pins.filter((pin) => pin.roots.includes(root));
    const left = leftAlone({ root, config }, { naming, anchors, scope });
    if (left) {
      results.push(left);
      continue;
    }
    plans.push({
      python: options.python ?? "python3",
      script,
      source,
      root,
      home,
      lockTimeoutSeconds: options.lockTimeoutSeconds ?? 25,
      releaseVersion,
      hostReleaseLink,
      installRoot,
      statusFile: statusFileFor(config),
      verifyTimeoutMs,
      ...(naming.length > 0 ? { stalePin: { key: naming[0].key, worker: naming[0].worker } } : {}),
    });
  }
  return { plans, results };
}

const describeOutcomes = (brokers) => brokers.map((entry) => ({ ...entry, ...describe(entry) }));

/**
 * Refreshes installed native preview broker consumers synchronously from `release`.
 * Fails closed on unreadable coordinator configs, refuses cross-installation or downgrade
 * overwrites, and skips any root a live `coordinatorConfig.previewBroker*` pin names.
 * Every entry carries `message`, what to tell the owner, and `warning`, whether the
 * broker was left without this release's code or could not be confirmed to run it.
 */
export function refreshInstalledPreviewBrokers(options) {
  const { plans, results } = planBrokerRefreshes(options);
  return describeOutcomes([...results, ...plans.map((plan) => runBrokerRefresherSync(plan))]);
}

/** Non-blocking variant for long-lived coordinator processes. */
export async function refreshInstalledPreviewBrokersAsync(options) {
  const { plans, results } = planBrokerRefreshes(options);
  const refreshed = await Promise.all(plans.map((plan) => runBrokerRefresherAsync(plan)));
  return describeOutcomes([...results, ...refreshed]);
}

function existingSkillNode(skillContent) {
  // Matches the rendered client command line: `'node' 'path/to/installation-agent.mjs' --config ...`
  const match = skillContent.match(/`([^`]+?)\s+[^`]*installation-agent\.mjs['"]?\s+--config/);
  if (!match) return undefined;
  const candidate = match[1]
    .trim()
    .replace(/^'(.*)'$/, "$1")
    .replace(/^"(.*)"$/, "$1");
  return candidate && existsSync(candidate) ? candidate : undefined;
}

function resolveSkillParameters({
  release,
  hostReleaseLink,
  node,
  origin,
  coordinatorConfig,
  client,
  existing,
}) {
  // Prefer explicit/public origins before local client.origin (often 127.0.0.1) so
  // INSTALLATION_SETTINGS_URL stays valid for owner links.
  const resolvedOrigin = firstString([
    origin,
    client?.publicOrigin,
    coordinatorConfig?.public?.origin,
    client?.origin,
  ]);
  const resolvedLink = firstString([
    hostReleaseLink,
    coordinatorConfig?.deployment?.hostReleaseLink,
    coordinatorConfig?.sourceUpdates?.currentReleaseLink,
    release,
  ]);
  const resolvedNode = firstString([
    node,
    coordinatorConfig?.host?.startupValidation?.node,
    existingSkillNode(existing),
    process.execPath,
  ]);
  return { resolvedOrigin, resolvedLink, resolvedNode };
}

/**
 * Re-renders `<hostRoot>/skills/installation-maintenance/SKILL.md` from `release`
 * while keeping the installation's origin and pointing the client command through
 * `hostReleaseLink` so future Host upgrades stay current automatically. Keeps a
 * `.previous` backup beside the skill file before replacing it.
 */
export function refreshHostMaintenanceSkill({
  release,
  hostRoot,
  hostReleaseLink,
  node,
  origin,
  coordinatorConfig,
}) {
  if (!hostRoot) return { status: "absent" };
  const skillFile = path.join(hostRoot, SKILL_RELATIVE);
  const clientFile = path.join(hostRoot, HOST_AGENT_CONFIG);
  const templateFile = path.join(release, INSTALLATION_SKILL);
  if (!existsSync(skillFile) || !existsSync(clientFile) || !existsSync(templateFile)) {
    return { status: "absent" };
  }
  try {
    const existing = readFileSync(skillFile, "utf8");
    const { resolvedOrigin, resolvedLink, resolvedNode } = resolveSkillParameters({
      release,
      hostReleaseLink,
      node,
      origin,
      coordinatorConfig,
      client: readJsonSafe(clientFile),
      existing,
    });
    if (typeof resolvedOrigin !== "string" || !resolvedOrigin) {
      return {
        status: "failed",
        path: skillFile,
        error: "Could not determine installation origin",
      };
    }
    const clientCommand = `${shellQuote(resolvedNode)} ${shellQuote(
      path.join(resolvedLink, AGENT_SCRIPT),
    )} --config ${shellQuote(clientFile)}`;
    const rendered = renderSkill(
      readFileSync(templateFile, "utf8"),
      resolvedOrigin.replace(/\/+$/, ""),
      clientCommand,
    );
    if (rendered === existing) return { status: "up-to-date", path: skillFile };
    const backupFile = `${skillFile}.previous`;
    privateWrite(backupFile, existing);
    privateWrite(skillFile, rendered);
    return { status: "updated", path: skillFile, backup: backupFile };
  } catch (error) {
    return {
      status: "failed",
      path: skillFile,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const capabilities = () => BROKER_CAPABILITIES.join(", ");
const brokerLog = (root) => path.join(root, "https-broker.stderr.log");

/**
 * A daemon CLI path the refresher wanted to repoint and had to leave: the broker keeps
 * running the release an abandoned link selects, which the owner must hear about.
 */
function describeHeldCommand(held) {
  if (!held) return "";
  const stays = `Its daemon CLI still runs through ${held.from?.at(-1)}, a Host release link this installation no longer uses, instead of ${held.to?.at(-1)}.`;
  if (held.reason === "fenced")
    return `${stays} A channel rebind fenced this broker's host-config.json to its exact bytes, and the broker refuses to run if they change, so the upgrade left the file alone. No tracked operation rewrites a fenced configuration yet (a channel rebind cannot be replayed): report this to the build role rather than editing the file.`;
  return `${stays} The upgrade left host-config.json alone because the broker's own startup check already fails (${String(held.reason).replace(/^startup-check-fails: /, "")}).`;
}

function describePinned(entry) {
  const { root, pin, worker, stale } = entry;
  const code = worker ? ` (${worker})` : "";
  if (pin === "previewBroker")
    return {
      warning: true,
      message: `Did not update the preview broker in ${root}: the coordinator's previewBroker record pins the digests of its installed files and checks them when the owner releases a stopped preview, so replacing them here would break that.${stale ? ` The record's code${code} is outside the installed releases, so it needs renewing.` : ""} Run a broker consumer deployment, then record a new previewBroker setting (request-broker-consumer-deployment, then request-coordinator-settings, in the installation-maintenance skill); the owner approves both in Installation controls.`,
    };
  return {
    warning: true,
    message: `Did not update the preview broker in ${root}: the coordinator's ${pin} record pins it to reviewed code in a release this installation still runs${code}. ${DEPLOYMENT_NEXT_STEP}`,
  };
}

function describeCurrent(entry) {
  const { root, verification, cliCommandHeld } = entry;
  const parts = [];
  if (verification?.status === "not-reported")
    parts.push(
      `The preview broker in ${root} already has this release's files, but its status does not report ${capabilities()} (saw ${verification.observed}). Read ${brokerLog(root)}.`,
    );
  else if (cliCommandHeld) parts.push(`The preview broker in ${root} has this release's files.`);
  if (cliCommandHeld) parts.push(describeHeldCommand(cliCommandHeld));
  return { warning: parts.length > 0, message: parts.join(" ") };
}

function describeUpdated(entry) {
  const { root, verification, stalePin, cliCommand, ledgerBackup, backup } = entry;
  const held = describeHeldCommand(entry.cliCommandHeld);
  const extras = held ? [held] : [];
  if (stalePin)
    extras.push(
      `The coordinator's ${stalePin.key} record names code outside the installed releases (${stalePin.worker}), so it no longer governs this broker and did not hold the refresh back. The record is unchanged.`,
    );
  if (cliCommand)
    extras.push(
      `Its daemon CLI now runs through ${cliCommand.to?.at(-1)} instead of ${cliCommand.from?.at(-1)}; owner releases of stopped previews approved before this must be approved again.`,
    );
  if (ledgerBackup) extras.push(`The ledger as the previous broker left it is in ${ledgerBackup}.`);
  const tail = extras.length > 0 ? ` ${extras.join(" ")}` : "";
  if (verification?.status === "confirmed")
    return {
      warning: Boolean(held),
      message: `Refreshed the preview broker in ${root}; it reports ${capabilities()}.${tail}`,
    };
  if (verification?.status === "timeout")
    return {
      warning: true,
      message: `Replaced the preview broker's files in ${root}, but it did not report ${capabilities()} within ${Math.round((verification.waitedMs ?? 0) / 1000)} seconds (saw ${verification.observed}). It runs every 10 seconds under launchd: read ${brokerLog(root)}. The previous files are in ${backup}.${tail}`,
    };
  return {
    warning: true,
    message: `Replaced the preview broker's files in ${root}, but could not confirm it runs them: its host-config.json names no status channel. Read ${brokerLog(root)} after its next run. The previous files are in ${backup}.${tail}`,
  };
}

/** The owner-facing sentence for one broker outcome. Only a confirmed, current broker is quiet. */
function describe(entry) {
  const { root } = entry;
  switch (entry.status) {
    case "updated":
      return describeUpdated(entry);
    case "up-to-date":
      return describeCurrent(entry);
    case "skipped-pinned":
      return describePinned(entry);
    case "skipped-legacy-dev":
    case "skipped-non-native":
      // Said in the step's line and nowhere else: nothing is wrong and nothing is to do.
      return {
        warning: false,
        message: `The preview broker in ${root} serves the legacy Dev container${entry.container ? ` ${entry.container}` : ""}; not updated; it is retired with the Dev container.`,
      };
    case "skipped-other-installation":
      return {
        warning: true,
        message: `Did not update the preview broker in ${root}: its daemon home and CLI belong to another installation. Upgrade that installation to update it.`,
      };
    case "skipped-newer-installed":
      return {
        warning: true,
        message: `Kept the preview broker in ${root}: its files are from ${entry.installedVersion}, newer than ${entry.releaseVersion}. Nothing to do.`,
      };
    case "skipped-unreadable-config":
      return {
        warning: true,
        message: `Did not update the preview broker in ${root}: the coordinator configuration could not be read, so its pins are unknown. Restore coordinator.json or run the installer with repair, then upgrade again.`,
      };
    case "failed":
      return {
        warning: true,
        message: `Could not update the preview broker in ${root}: ${entry.error}. Its files are as they were unless this says otherwise; fix that and upgrade again.`,
      };
    default:
      return {
        warning: true,
        message: `The preview broker in ${root} was not updated (${entry.status}${entry.reason ? `: ${entry.reason}` : ""}).`,
      };
  }
}

/** One sentence per broker that has something to say, then the maintenance skill. */
export function formatCompanionRefreshSummary({ brokers, skill }) {
  const parts = brokers
    .map((entry) => entry.message ?? describe(entry).message)
    .filter((message) => message);
  if (skill.status === "updated") parts.push("Updated the Host maintenance skill.");
  else if (skill.status === "failed")
    parts.push(`Host maintenance skill could not be refreshed: ${skill.error}.`);
  return parts.join(" ");
}

/** The sentences an upgrade must still show when it ends: brokers it did not bring current. */
export function companionWarnings({ brokers, skill }) {
  const warnings = brokers
    .filter((entry) => entry.warning ?? describe(entry).warning)
    .map((entry) => entry.message ?? describe(entry).message);
  if (skill?.status === "failed")
    warnings.push(`Host maintenance skill could not be refreshed: ${skill.error}.`);
  return warnings;
}

function loadCoordinatorContext(options) {
  if (options.coordinatorConfigUnreadable) {
    return { coordinatorConfig: undefined, coordinatorConfigUnreadable: true };
  }
  if (options.coordinatorConfig !== undefined) {
    return {
      coordinatorConfig: options.coordinatorConfig,
      coordinatorConfigUnreadable: false,
    };
  }
  if (!options.coordinatorConfigFile) {
    return { coordinatorConfig: undefined, coordinatorConfigUnreadable: false };
  }
  const parsed = readJsonSafe(options.coordinatorConfigFile);
  return {
    coordinatorConfig: parsed,
    coordinatorConfigUnreadable: parsed === undefined,
  };
}

function companionFailureResult(error) {
  const detail = error instanceof Error ? error.message : String(error);
  const summary = `Companion refresh needs attention (${detail}).`;
  return {
    brokers: [],
    skill: { status: "failed", error: detail },
    summary,
    warnings: [summary],
  };
}

function companionResult(brokers, skill) {
  return {
    brokers,
    skill,
    summary: formatCompanionRefreshSummary({ brokers, skill }),
    warnings: companionWarnings({ brokers, skill }),
  };
}

/** Refreshes all installed native Host companions synchronously. Never throws. */
export function refreshInstalledCompanions(options) {
  try {
    const context = loadCoordinatorContext(options);
    const merged = { ...options, ...context };
    const brokers = refreshInstalledPreviewBrokers(merged);
    return companionResult(brokers, refreshHostMaintenanceSkill(merged));
  } catch (error) {
    return companionFailureResult(error);
  }
}

/** Async non-blocking companion refresh for long-lived coordinator processes. Never throws. */
export async function refreshInstalledCompanionsAsync(options) {
  try {
    const context = loadCoordinatorContext(options);
    const merged = { ...options, ...context };
    const brokers = await refreshInstalledPreviewBrokersAsync(merged);
    return companionResult(brokers, refreshHostMaintenanceSkill(merged));
  } catch (error) {
    return companionFailureResult(error);
  }
}

function matchPlanInFolder(folder, selected) {
  const plan = readJsonSafe(path.join(folder, JOURNAL))?.plan;
  const planLink = plan?.paths?.hostReleaseLink;
  if (typeof planLink !== "string" || safeRealpath(planLink) !== selected) return null;
  const configFile = plan.paths?.coordinatorConfig;
  const coordinatorConfig = configFile ? readJsonSafe(configFile) : undefined;
  return {
    installRoot: folder,
    hostRoot: plan.paths?.host,
    hostHome: plan.paths?.hostHome,
    hostReleaseLink: planLink,
    node: plan.executables?.node,
    coordinatorConfig,
    coordinatorConfigUnreadable: Boolean(configFile && coordinatorConfig === undefined),
  };
}

function matchCoordinatorInFolder(folder, selected) {
  for (const candidate of [
    path.join(folder, "coordinator.json"),
    path.join(folder, "host", "coordinator.json"),
  ]) {
    if (!existsSync(candidate)) continue;
    const coordinatorConfig = readJsonSafe(candidate);
    if (!coordinatorConfig) continue;
    const link = firstString([
      coordinatorConfig.deployment?.hostReleaseLink,
      coordinatorConfig.sourceUpdates?.currentReleaseLink,
    ]);
    if (link && safeRealpath(link) === selected) {
      return {
        installRoot: coordinatorConfig.deployment?.installRoot ?? folder,
        hostRoot: path.dirname(candidate),
        hostHome: coordinatorConfig.host?.startupValidation?.home,
        hostReleaseLink: link,
        coordinatorConfig,
        coordinatorConfigUnreadable: false,
      };
    }
  }
  return null;
}

function matchInstallationInFolder(folder, selected) {
  return matchPlanInFolder(folder, selected) ?? matchCoordinatorInFolder(folder, selected);
}

const NOTHING_INSTALLED = { brokers: [], skill: { status: "absent" }, summary: "", warnings: [] };

/**
 * Discovers the installation that runs `release` as its Host (matching `installReleaseCommand`
 * in `scripts/installer/command.mjs`) and refreshes its installed native Host companions.
 * Never throws.
 */
export function refreshReleaseCompanions({
  release,
  home = os.homedir(),
  python = "python3",
  lockTimeoutSeconds = 25,
  verifyTimeoutMs,
}) {
  try {
    const selected = safeRealpath(release);
    if (!selected) return NOTHING_INSTALLED;
    for (let folder = path.dirname(selected); ; folder = path.dirname(folder)) {
      const match = matchInstallationInFolder(folder, selected);
      if (match) {
        return refreshInstalledCompanions({
          ...match,
          release: selected,
          home,
          python,
          lockTimeoutSeconds,
          verifyTimeoutMs,
        });
      }
      if (folder === path.dirname(folder)) return NOTHING_INSTALLED;
    }
  } catch (error) {
    return companionFailureResult(error);
  }
}
