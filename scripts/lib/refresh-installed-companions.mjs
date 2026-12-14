// Refreshes installed native Host companion artifacts (native preview broker consumers
// and Host installation-maintenance skill) from the selected release whenever a Host
// upgrade completes. Never weakens broker security pins, never touches host-config.json
// or ledgers, fails closed when coordinator config is unreadable, refuses cross-installation
// or downgrade overwrites, and never throws out of a Host upgrade.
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

function readNativeBrokerConfig(directory) {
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
  return parsed?.runtime === "native" ? parsed : null;
}

function pinnedBrokerRoots(coordinatorConfig) {
  const pinned = new Set();
  const add = (candidate) => {
    if (typeof candidate !== "string" || !candidate) return;
    pinned.add(safeRealpath(candidate) ?? path.resolve(candidate));
  };
  const deploymentRoots = coordinatorConfig?.previewBrokerDeployment?.roots;
  if (Array.isArray(deploymentRoots)) {
    for (const root of deploymentRoots) add(root);
  }
  const configPaths = coordinatorConfig?.previewBroker?.configPaths;
  if (Array.isArray(configPaths)) {
    for (const configPath of configPaths) {
      if (typeof configPath === "string" && configPath) add(path.dirname(configPath));
    }
  }
  return pinned;
}

function isWithinDirectory(target, parent) {
  if (!target || !parent) return false;
  const relative = path.relative(parent, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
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

function discoverNativeBrokerEntries({ home, hostRoot }) {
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

  const seen = new Set();
  const entries = [];
  for (const candidate of candidates) {
    const config = readNativeBrokerConfig(candidate);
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

function buildRefresherArgs({ script, source, root, home, lockTimeoutSeconds, releaseVersion }) {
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

function runBrokerRefresherSync(input) {
  const python = resolvePythonExecutable(input.python);
  const args = buildRefresherArgs(input);
  const run = spawnSync(python, args, {
    encoding: "utf8",
    timeout: Math.max(45_000, (input.lockTimeoutSeconds + 15) * 1000),
  });
  return parseRefresherOutput({
    root: input.root,
    status: run.status,
    stdout: run.stdout,
    stderr: run.stderr,
    error: run.error?.message,
  });
}

async function runBrokerRefresherAsync(input) {
  const python = resolvePythonExecutable(input.python);
  const args = buildRefresherArgs(input);
  try {
    const { stdout, stderr } = await execFileAsync(python, args, {
      encoding: "utf8",
      timeout: Math.max(45_000, (input.lockTimeoutSeconds + 15) * 1000),
    });
    return parseRefresherOutput({ root: input.root, status: 0, stdout, stderr });
  } catch (error) {
    return parseRefresherOutput({
      root: input.root,
      status: typeof error?.code === "number" ? error.code : 1,
      stdout: typeof error?.stdout === "string" ? error.stdout : "",
      stderr: typeof error?.stderr === "string" ? error.stderr : "",
      error: !error?.stdout && !error?.stderr ? error?.message : undefined,
    });
  }
}

function planBrokerRefreshes(options) {
  const {
    release,
    home = os.homedir(),
    hostRoot,
    installRoot,
    hostHome,
    hostReleaseLink,
    coordinatorConfig,
    coordinatorConfigUnreadable = false,
  } = options;
  const script = path.join(release, BROKER_REFRESHER);
  const source = path.join(release, TAILSCALE_SOURCE);
  if (!existsSync(script) || !existsSync(source)) return { plans: [], results: [] };

  const entries = discoverNativeBrokerEntries({ home, hostRoot });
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

  const pinned = pinnedBrokerRoots(coordinatorConfig);
  const releaseVersion = options.releaseVersion ?? readReleaseVersion(release);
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
    if (pinned.has(root)) {
      results.push({
        status: "skipped-pinned",
        root,
        reason: "Managed by pinned coordinator preview broker configuration",
      });
      continue;
    }
    if (!brokerBelongsToInstallation(root, config, scope)) {
      results.push({
        status: "skipped-other-installation",
        root,
        reason: "Preview broker belongs to another installation",
      });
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
    });
  }
  return { plans, results };
}

/**
 * Refreshes installed native preview broker consumers synchronously from `release`.
 * Fails closed on unreadable coordinator configs, refuses cross-installation or downgrade
 * overwrites, and skips any root pinned by `coordinatorConfig.previewBroker*`.
 */
export function refreshInstalledPreviewBrokers(options) {
  const { plans, results } = planBrokerRefreshes(options);
  return [...results, ...plans.map((plan) => runBrokerRefresherSync(plan))];
}

/** Non-blocking variant for long-lived coordinator processes. */
export async function refreshInstalledPreviewBrokersAsync(options) {
  const { plans, results } = planBrokerRefreshes(options);
  const refreshed = await Promise.all(plans.map((plan) => runBrokerRefresherAsync(plan)));
  return [...results, ...refreshed];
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

export function formatCompanionRefreshSummary({ brokers, skill }) {
  const parts = [];
  const updatedBrokers = brokers.filter((entry) => entry.status === "updated");
  const failedBrokers = brokers.filter((entry) => entry.status === "failed");
  const unreadableConfigBrokers = brokers.filter(
    (entry) => entry.status === "skipped-unreadable-config",
  );
  const otherInstallBrokers = brokers.filter(
    (entry) => entry.status === "skipped-other-installation",
  );
  const newerBrokers = brokers.filter((entry) => entry.status === "skipped-newer-installed");
  if (updatedBrokers.length > 0) {
    parts.push(
      updatedBrokers.length === 1
        ? "Refreshed the installed preview broker."
        : `Refreshed ${updatedBrokers.length} installed preview brokers.`,
    );
  }
  if (otherInstallBrokers.length > 0) {
    parts.push(
      "Skipped preview broker refresh because the installed broker belongs to another installation.",
    );
  }
  if (newerBrokers.length > 0) {
    parts.push("Kept newer installed preview broker consumers.");
  }
  if (unreadableConfigBrokers.length > 0) {
    parts.push(
      "Skipped preview broker refresh because the coordinator configuration could not be read.",
    );
  }
  if (failedBrokers.length > 0) {
    const detail = failedBrokers.map((entry) => `${entry.root}: ${entry.error}`).join("; ");
    parts.push(`Preview broker refresh needs attention (${detail}).`);
  }
  if (skill.status === "updated") parts.push("Updated the Host maintenance skill.");
  else if (skill.status === "failed")
    parts.push(`Host maintenance skill could not be refreshed: ${skill.error}.`);
  return parts.join(" ");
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
  return {
    brokers: [],
    skill: { status: "failed", error: detail },
    summary: `Companion refresh needs attention (${detail}).`,
  };
}

/** Refreshes all installed native Host companions synchronously. Never throws. */
export function refreshInstalledCompanions(options) {
  try {
    const context = loadCoordinatorContext(options);
    const merged = { ...options, ...context };
    const brokers = refreshInstalledPreviewBrokers(merged);
    const skill = refreshHostMaintenanceSkill(merged);
    return {
      brokers,
      skill,
      summary: formatCompanionRefreshSummary({ brokers, skill }),
    };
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
    const skill = refreshHostMaintenanceSkill(merged);
    return {
      brokers,
      skill,
      summary: formatCompanionRefreshSummary({ brokers, skill }),
    };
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
}) {
  try {
    const selected = safeRealpath(release);
    if (!selected) return { brokers: [], skill: { status: "absent" }, summary: "" };
    for (let folder = path.dirname(selected); ; folder = path.dirname(folder)) {
      const match = matchInstallationInFolder(folder, selected);
      if (match) {
        return refreshInstalledCompanions({
          ...match,
          release: selected,
          home,
          python,
          lockTimeoutSeconds,
        });
      }
      if (folder === path.dirname(folder)) {
        return { brokers: [], skill: { status: "absent" }, summary: "" };
      }
    }
  } catch (error) {
    return companionFailureResult(error);
  }
}
