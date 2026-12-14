// Refreshes installed Host companion artifacts (preview broker consumers, container
// preview helpers/recovery, and Host installation-maintenance skill) from the selected
// release whenever a Host upgrade completes. Never weakens broker security pins, never
// touches host-config.json or ledgers, and never fails a Host upgrade that already
// switched releases.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENT_SCRIPT, INSTALLATION_SKILL, renderSkill } from "../installer/host-installation.mjs";
import { privateWrite, shellQuote } from "../installer/primitives.mjs";

const BROKER_REFRESHER = path.join("docker", "tailscale", "refresh_broker_consumers.py");
const TAILSCALE_SOURCE = path.join("docker", "tailscale");
const JOURNAL = path.join("state", "install.json");
const SKILL_RELATIVE = path.join("skills", "installation-maintenance", "SKILL.md");
const HOST_AGENT_CONFIG = "host-agent.json";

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

function isInstalledBrokerRoot(directory) {
  if (typeof directory !== "string" || !directory) return false;
  try {
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) return false;
  } catch {
    return false;
  }
  return (
    existsSync(path.join(directory, "host-config.json")) &&
    existsSync(path.join(directory, "https_broker.py"))
  );
}

function pinnedBrokerRoots(coordinatorConfig) {
  const pinned = new Set();
  const add = (candidate) => {
    if (typeof candidate !== "string" || !candidate) return;
    pinned.add(safeRealpath(candidate) ?? path.resolve(candidate));
  };
  for (const root of coordinatorConfig?.previewBrokerDeployment?.roots ?? []) add(root);
  for (const configPath of coordinatorConfig?.previewBroker?.configPaths ?? []) {
    if (typeof configPath === "string" && configPath) add(path.dirname(configPath));
  }
  return pinned;
}

function discoverBrokerRoots({ home, hostRoot, containerDirectory, coordinatorConfig }) {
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
  const resolvedContainerDir =
    containerDirectory ?? coordinatorConfig?.deployment?.containerDirectory;
  if (resolvedContainerDir) candidates.push(resolvedContainerDir);

  const seen = new Set();
  const roots = [];
  for (const candidate of candidates) {
    if (!isInstalledBrokerRoot(candidate)) continue;
    const canonical = safeRealpath(candidate);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    roots.push(canonical);
  }
  return roots;
}

function runBrokerRefresher({ python, script, source, root, home, lockTimeoutSeconds }) {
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
  const run = spawnSync(python, args, {
    encoding: "utf8",
    timeout: Math.max(45_000, (lockTimeoutSeconds + 15) * 1000),
  });
  if (run.error) return { status: "failed", root, error: run.error.message };
  let parsed = null;
  try {
    parsed = JSON.parse((run.stdout ?? "").trim());
  } catch {
    parsed = null;
  }
  if (run.status === 0 && parsed && typeof parsed.status === "string") return parsed;
  const detail =
    parsed?.error ??
    ((run.stderr ?? "").trim() || (run.stdout ?? "").trim() || `exit ${run.status}`);
  return { status: "failed", root, error: detail };
}

/**
 * Refreshes installed native and container preview broker consumers from `release`.
 * Respects `https-broker.lock` via `refresh_broker_consumers.py` and skips any root
 * explicitly pinned by `coordinatorConfig.previewBroker` / `previewBrokerDeployment`.
 */
export function refreshInstalledPreviewBrokers({
  release,
  home = os.homedir(),
  hostRoot,
  containerDirectory,
  coordinatorConfig,
  python = "python3",
  lockTimeoutSeconds = 25,
}) {
  const script = path.join(release, BROKER_REFRESHER);
  const source = path.join(release, TAILSCALE_SOURCE);
  if (!existsSync(script) || !existsSync(source)) return [];

  const roots = discoverBrokerRoots({ home, hostRoot, containerDirectory, coordinatorConfig });
  if (roots.length === 0) return [];

  const pinned = pinnedBrokerRoots(coordinatorConfig);
  return roots.map((root) => {
    if (pinned.has(root)) {
      return {
        status: "skipped-pinned",
        root,
        reason: "Managed by pinned coordinator preview broker configuration",
      };
    }
    return runBrokerRefresher({ python, script, source, root, home, lockTimeoutSeconds });
  });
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

function firstString(values) {
  return values.find((value) => typeof value === "string" && value.length > 0);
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
  const resolvedOrigin = firstString([
    origin,
    client?.publicOrigin,
    client?.origin,
    coordinatorConfig?.public?.origin,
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
 * `hostReleaseLink` so future Host upgrades stay current automatically.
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
    privateWrite(skillFile, rendered);
    return { status: "updated", path: skillFile };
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
  if (updatedBrokers.length > 0) {
    parts.push(
      updatedBrokers.length === 1
        ? "Refreshed the installed preview broker."
        : `Refreshed ${updatedBrokers.length} installed preview brokers.`,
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

/** Refreshes all installed Host companions for an upgraded release. Never throws. */
export function refreshInstalledCompanions(options) {
  const coordinatorConfig =
    options.coordinatorConfig ??
    (options.coordinatorConfigFile ? readJsonSafe(options.coordinatorConfigFile) : undefined);
  const brokers = refreshInstalledPreviewBrokers({ ...options, coordinatorConfig });
  const skill = refreshHostMaintenanceSkill({ ...options, coordinatorConfig });
  return {
    brokers,
    skill,
    summary: formatCompanionRefreshSummary({ brokers, skill }),
  };
}

function matchPlanInFolder(folder, selected) {
  const plan = readJsonSafe(path.join(folder, JOURNAL))?.plan;
  const planLink = plan?.paths?.hostReleaseLink;
  if (typeof planLink !== "string" || safeRealpath(planLink) !== selected) return null;
  const configFile = plan.paths?.coordinatorConfig;
  return {
    hostRoot: plan.paths?.host,
    hostReleaseLink: planLink,
    containerDirectory: plan.paths?.container,
    node: plan.executables?.node,
    coordinatorConfig: configFile ? readJsonSafe(configFile) : undefined,
  };
}

function matchCoordinatorInFolder(folder, selected) {
  for (const candidate of [
    path.join(folder, "coordinator.json"),
    path.join(folder, "host", "coordinator.json"),
  ]) {
    const coordinatorConfig = readJsonSafe(candidate);
    const link = firstString([
      coordinatorConfig?.deployment?.hostReleaseLink,
      coordinatorConfig?.sourceUpdates?.currentReleaseLink,
    ]);
    if (link && safeRealpath(link) === selected) {
      return {
        hostRoot: path.dirname(candidate),
        hostReleaseLink: link,
        containerDirectory: coordinatorConfig?.deployment?.containerDirectory,
        coordinatorConfig,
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
 * in `scripts/installer/command.mjs`) and refreshes its installed companions.
 */
export function refreshReleaseCompanions({
  release,
  home = os.homedir(),
  python = "python3",
  lockTimeoutSeconds = 25,
}) {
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
}
