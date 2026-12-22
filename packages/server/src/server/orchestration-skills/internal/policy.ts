import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentSessionConfig } from "../../agent/agent-sdk-types.js";
import type {
  SkillPolicy,
  SkillSnapshot,
  InstallationSkill,
  SkillInstallation,
  SkillInventory,
} from "@getpaseo/protocol/skill-library";
import {
  claudeConfigRoots,
  inventorySkills,
  missing,
  readPackage,
  skillMetadata,
  skillRoots,
  SkillLibraryError,
  type SkillRoot,
} from "./inventory.js";

export function isRestricted(policy: SkillPolicy | undefined): boolean {
  if (!policy) return false;
  return policy.mode !== "inherit" || policy.include.length > 0 || policy.exclude.length > 0;
}

/** The installation's shared definitions and the exclusions that apply to one launch. */
export interface InstallationSkillScope {
  definitions: readonly InstallationSkill[];
  excludedIdentities: readonly string[];
}

interface SkillCaptureOptions {
  home?: string;
  /** The CODEX_HOME a Codex session will launch with; defaults to ~/.codex under `home`. */
  codexHome?: string;
  /** The HOME an Antigravity session will launch with; defaults to `home`. */
  antigravityHome?: string;
  nativeDefaults?: string[] | (() => Promise<string[]>);
  /** Skills the provider labels as bundled with its own binary; read only for inherited restrictions. */
  providerBuiltins?: () => Promise<string[]>;
  installation?: InstallationSkillScope;
}
const INHERITED_SKILLS: SkillPolicy = { mode: "inherit", include: [], exclude: [] };

// Keep local replacements out of persisted config so every reopening rechecks the original selectors.
const localSkillSnapshots = new WeakMap<AgentSessionConfig, LocalSkillSnapshot>();

export function sessionSkillSnapshot(config: AgentSessionConfig): SkillSnapshot | undefined {
  return (
    localSkillSnapshots.get(config)?.snapshot ??
    config.skillSnapshot ??
    config.profileLaunch?.skillSnapshot
  );
}

/** Records a refreshed selection in the field the session's selection was captured into. */
export function replaceSessionSkillSnapshot(
  config: AgentSessionConfig,
  snapshot: SkillSnapshot,
): void {
  localSkillSnapshots.delete(config);
  const launch = config.profileLaunch;
  if (!config.skillSnapshot && launch?.skillSnapshot) {
    config.profileLaunch = { ...launch, skillSnapshot: snapshot };
    return;
  }
  config.skillSnapshot = snapshot;
}

/** Shared definitions a launch may use: neither excluded nor identical to an excluded one. */
export function availableInstallationDefinitions(
  installation: InstallationSkillScope,
): InstallationSkill[] {
  const excludedHashes = new Set(
    installation.definitions
      .filter((definition) => installation.excludedIdentities.includes(definition.identity))
      .map((definition) => definition.sha256),
  );
  return installation.definitions.filter((definition) => !excludedHashes.has(definition.sha256));
}

function installationCandidates(
  candidates: SkillInstallation[],
  options: SkillCaptureOptions,
  policy: SkillPolicy,
) {
  const installation = options.installation;
  if (!installation) return { candidates, restricted: false };
  const definitions = availableInstallationDefinitions(installation);
  if (policy.mode === "inherit") {
    for (const definition of definitions)
      if (!candidates.some((skill) => skill.sha256 === definition.sha256))
        throw new SkillLibraryError(
          "shared_skill_unavailable",
          `Install the verified shared content before launching with ${definition.name}`,
        );
  }
  const allowed = new Set(definitions.map((definition) => definition.sha256));
  const available = candidates.filter(
    (skill) => skill.owner !== "personal" || (skill.sha256 !== null && allowed.has(skill.sha256)),
  );
  return {
    candidates: available,
    restricted:
      available.length !== candidates.length || installation.excludedIdentities.length > 0,
  };
}

async function prepareSkillSelection(
  config: AgentSessionConfig,
  provider: string,
  options: SkillCaptureOptions = {},
) {
  const launch = config.profileLaunch;
  const policy = launch?.profile.skillPolicy ?? INHERITED_SKILLS;
  localSkillSnapshots.delete(config);
  delete config.skillSnapshot;
  if (launch) delete launch.skillSnapshot;
  if (!options.installation && !isRestricted(policy)) return null;
  if (provider !== "claude" && provider !== "codex") {
    if (!isRestricted(policy) && !options.installation?.excludedIdentities.length) return null;
    throw new SkillLibraryError(
      "unsupported_policy",
      "This provider has no verified session skill filter. Use inherited defaults or select a supported Claude or Codex provider.",
    );
  }
  const inventory = await inventorySkills({
    home: options.home,
    cwd: config.cwd,
    ...(provider === "codex" && options.codexHome ? { codexHome: options.codexHome } : {}),
  });
  const observed = inventory.skills.filter((skill) => skill.providers.includes(provider));
  const available = installationCandidates(observed, options, policy);
  if (!isRestricted(policy) && !available.restricted) return null;
  const candidates = available.candidates;
  let nativeDefaults: string[] | undefined;
  if (policy.mode === "inherit")
    nativeDefaults =
      typeof options.nativeDefaults === "function"
        ? await options.nativeDefaults()
        : options.nativeDefaults;
  return { launch, policy, inventory, observed, candidates, nativeDefaults };
}

export async function captureSkillPolicy(
  config: AgentSessionConfig,
  provider: string,
  options: SkillCaptureOptions = {},
): Promise<void> {
  const prepared = await prepareSkillSelection(config, provider, options);
  if (!prepared) return;
  const { launch, policy, inventory, observed, candidates, nativeDefaults } = prepared;
  let include: string[] = [];
  if (policy.mode === "selected") include = policy.skills;
  if (policy.mode === "inherit") include = policy.include;
  for (const identity of include) {
    if (!candidates.some((skill) => skill.identity === identity))
      throw new SkillLibraryError(
        "missing_skill",
        `Selected skill is unavailable in this environment: ${identity}`,
      );
  }
  const selectedHashes = new Set(
    candidates.filter((skill) => include.includes(skill.identity)).map((skill) => skill.sha256),
  );
  const exclusions = policy.mode === "inherit" ? policy.exclude : [];
  const excludedHashes = new Set(
    candidates.filter((skill) => exclusions.includes(skill.identity)).map((skill) => skill.sha256),
  );
  const selected = candidates.filter((skill) => {
    if (policy.mode === "none") return false;
    if (policy.mode === "selected") return selectedHashes.has(skill.sha256);
    const enabledByDefault = nativeDefaults ? nativeDefaults.includes(skill.name) : true;
    return (
      (enabledByDefault || selectedHashes.has(skill.sha256)) && !excludedHashes.has(skill.sha256)
    );
  });
  const snapshot: SkillSnapshot = { capturedAt: new Date().toISOString(), provider, skills: [] };
  // Provider defaults without an inspectable package cannot be hash-pinned, so only skills
  // Claude itself labels as bundled are kept, by name. Every other unpackaged default (account,
  // plugin and command names the inventory cannot see) stays out. Codex filters by package
  // path, so bundled names stay out there.
  const builtins = await bundledSkillNames(provider, policy, options, observed);
  if (builtins.length) snapshot.builtins = builtins;
  for (const skill of selected) {
    if (!skill.sha256 || skill.issues.length || (skill.owner === "plugin" && provider !== "codex"))
      throw new SkillLibraryError(
        "unverified_skill",
        `Cannot verify a unique provider selector for ${skill.name}`,
      );
    const conflicting = observed.some(
      (other) => other.name === skill.name && other.sha256 !== skill.sha256,
    );
    if (conflicting)
      throw new SkillLibraryError(
        "ambiguous_skill",
        `Multiple packages use the provider selector ${skill.name}`,
      );
    snapshot.skills.push({
      identity: skill.identity,
      name: skill.name,
      path: skill.resolvedPath ?? skill.path,
      sha256: skill.sha256,
    });
  }
  const failures = inventory.roots.filter((root) => root.status === "error");
  if (failures.length)
    throw new SkillLibraryError(
      "incomplete_inventory",
      "Skill discovery is incomplete; resolve inventory errors before launching a restricted profile",
    );
  if (options.installation) config.skillSnapshot = snapshot;
  else if (launch) launch.skillSnapshot = snapshot;
}

type FrozenSkill = SkillSnapshot["skills"][number];

interface SkillSnapshotLogger {
  warn(details: Record<string, unknown>, message: string): void;
}

interface VerifySkillSnapshotOptions {
  claudeConfigDir?: string;
  logger?: SkillSnapshotLogger;
}

interface LocalSkillSnapshot {
  snapshot: SkillSnapshot;
  pending: FrozenSkill[];
}

interface ResolvedSkillSnapshot extends LocalSkillSnapshot {
  dropped: string[];
}

const remappedClaudeSkills = new WeakSet<FrozenSkill>();

export async function verifySkillSnapshot(
  config: AgentSessionConfig,
  options: VerifySkillSnapshotOptions = {},
): Promise<string[] | undefined> {
  const recorded = sessionSkillSnapshot(config);
  if (!recorded && !isRestricted(config.profileLaunch?.profile.skillPolicy)) return undefined;
  if (!recorded)
    throw new SkillLibraryError(
      "missing_snapshot",
      "This restricted task has no verified skill snapshot. Recreate it with the reviewed profile.",
    );

  const provider = recorded.provider;
  let inventory: Promise<SkillInventory> | undefined;
  function currentInventory(): Promise<SkillInventory> {
    return (inventory ??= inventorySkills({
      cwd: config.cwd,
      claudeConfigDir: options.claudeConfigDir,
      provider,
    }));
  }

  const resolved = await resolveSkillSnapshot(config, recorded, async (skill) => {
    const current = await currentInventory();
    const copy = current.skills.find(
      (candidate) =>
        candidate.sha256 === skill.sha256 &&
        candidate.name === skill.name &&
        candidate.providers.includes(recorded.provider) &&
        !candidate.issues.length,
    );
    if (current.roots.some((root) => root.status === "error"))
      throw incompleteSkillDiscovery(skill.name);
    if (copy) return copy.resolvedPath ?? copy.path;
    for (const candidate of current.skills) {
      if (!candidate.issues.length) continue;
      const names = await claimedNames(candidate);
      if (!names || names.includes(skill.name)) throw incompleteSkillDiscovery(skill.name);
    }
    return undefined;
  });

  const { snapshot } = resolved;
  let builtins = snapshot.builtins ?? [];
  if (snapshot.provider === "claude" && (snapshot.skills.length || builtins.length)) {
    builtins = await verifyClaudeSelectors(
      config,
      recorded,
      snapshot,
      await currentInventory(),
      options,
    );
  }
  applySkillSnapshot(config, recorded, resolved, options.logger);
  return [...new Set([...snapshot.skills.map((skill) => skill.name), ...builtins])];
}

async function verifyClaudeSelectors(
  config: AgentSessionConfig,
  recorded: SkillSnapshot,
  snapshot: SkillSnapshot,
  current: SkillInventory,
  options: VerifySkillSnapshotOptions,
): Promise<string[]> {
  let builtins = snapshot.builtins ?? [];
  const baselineRoots = await skillRoots(os.homedir(), config.cwd);
  const claudeRoots = baselineRoots.filter((root) => root.providers.includes("claude"));
  if (options.claudeConfigDir) claudeRoots.push(...claudeConfigRoots(options.claudeConfigDir));
  if (builtins.length) {
    // A package or command that claims a built-in name is enabled by the same selector.
    const claimed = await claimedSkillNames(current, claudeRoots);
    builtins = claimed ? builtins.filter((name) => !claimed.has(name)) : [];
  }

  const remapped = snapshot.skills.filter(
    (skill) => remappedClaudeSkills.has(skill) || !recorded.skills.includes(skill),
  );
  await verifyRemappedClaudeSelectors(remapped, current, claudeRoots);

  // Of the config folder, only skills directly in its skills folder join the package selector
  // check: Vorteo's links to the daemon's skills sit there (the same package), and so would an
  // account's own skill that Claude lists under a selected name instead. Claude's synced
  // skills often share a shared package's name and stay out.
  const baseline = baselineRoots.map((root) => root.path);
  const accountSkills = options.claudeConfigDir
    ? path.join(path.resolve(options.claudeConfigDir), "skills")
    : null;
  for (const candidate of current.skills) {
    if (!candidate.providers.includes("claude")) continue;
    const inBaseline = baseline.some((root) => candidate.path.startsWith(root + path.sep));
    const inAccountSkills =
      accountSkills !== null && path.dirname(candidate.path) === accountSkills;
    if (!inBaseline && !inAccountSkills) continue;
    const selected = snapshot.skills.find((skill) => skill.name === candidate.name);
    if (selected && candidate.sha256 !== selected.sha256)
      throw new SkillLibraryError(
        "ambiguous_skill",
        `Provider selector ${candidate.name} now refers to a different package. Review the profile before continuing.`,
      );
  }
  for (const skill of remapped) remappedClaudeSkills.add(skill);
  return builtins;
}

async function verifyRemappedClaudeSelectors(
  remapped: FrozenSkill[],
  current: SkillInventory,
  roots: SkillRoot[],
): Promise<void> {
  const first = remapped[0];
  if (!first) return;
  const commands = await commandNames(roots);
  if (!commands || current.roots.some((root) => root.status === "error"))
    throw incompleteSkillDiscovery(first.name);
  const selected = new Map(remapped.map((skill) => [skill.name, skill.sha256]));
  for (const name of commands) {
    if (selected.has(name)) throw ambiguousClaudeSkill(name);
  }
  for (const candidate of current.skills) {
    if (!candidate.providers.includes("claude")) continue;
    const names = await claimedNames(candidate);
    if (!names) throw incompleteSkillDiscovery(first.name);
    for (const name of names) {
      const hash = selected.get(name);
      if (!hash) continue;
      if (candidate.issues.length) throw incompleteSkillDiscovery(name);
      if (hash !== candidate.sha256) throw ambiguousClaudeSkill(name);
    }
  }
}

function incompleteSkillDiscovery(name: string): SkillLibraryError {
  return new SkillLibraryError(
    "incomplete_inventory",
    `Skill discovery is incomplete. Retry before changing the selection for ${name}.`,
  );
}

function ambiguousClaudeSkill(name: string): SkillLibraryError {
  return new SkillLibraryError(
    "ambiguous_skill",
    `Cannot verify that provider selector ${name} refers only to its recorded package. Review the profile before continuing.`,
  );
}

/** Verify recorded content and resolve missing paths in the provider's own discovery context. */
export async function resolveSkillSnapshot(
  config: AgentSessionConfig,
  snapshot: SkillSnapshot,
  findCopy: (skill: FrozenSkill, phase: "recorded" | "pending") => Promise<string | undefined>,
): Promise<ResolvedSkillSnapshot> {
  const restricted = isRestricted(config.profileLaunch?.profile.skillPolicy);
  const skills: FrozenSkill[] = [];
  const dropped: string[] = [];
  const pending: FrozenSkill[] = [];
  const retryOnRefresh = snapshot.provider === "codex";
  let changed = false;
  for (const skill of snapshot.skills) {
    const hash = await readPackage(skill.path).then(
      (pkg) => pkg.hash,
      (error: unknown) => {
        if (missing(error)) return null;
        throw error;
      },
    );
    if (hash === skill.sha256) {
      skills.push(skill);
      continue;
    }
    if (hash !== null)
      throw new SkillLibraryError(
        "skill_changed",
        `Skill ${skill.name} changed after launch. Restore its recorded version or recreate this task.`,
      );

    changed = true;
    const copy = await findCopy(skill, "recorded");
    if (copy) {
      skills.push({ ...skill, path: copy });
      continue;
    }
    if (restricted)
      throw new SkillLibraryError(
        "skill_not_installed",
        `Skill ${skill.name} was recorded on another computer and is not installed here; recreate the task or install it.`,
      );
    dropped.push(skill.name);
    if (retryOnRefresh) pending.push(skill);
  }

  // Codex can update its filter on the same connection as catalog visibility changes.
  // Claude's allowlist belongs to its running query, so it retries omissions on reopen.
  for (const skill of localSkillSnapshots.get(config)?.pending ?? []) {
    const copy = await findCopy(skill, "pending");
    if (copy) {
      skills.push({ ...skill, path: copy });
      changed = true;
    } else {
      pending.push(skill);
    }
  }
  return { snapshot: changed ? { ...snapshot, skills } : snapshot, dropped, pending };
}

export function applySkillSnapshot(
  config: AgentSessionConfig,
  recorded: SkillSnapshot,
  resolved: ResolvedSkillSnapshot,
  logger?: SkillSnapshotLogger,
): void {
  if (sessionSkillSnapshot(config) !== recorded)
    throw new SkillLibraryError(
      "skill_snapshot_changed",
      "The session skill selection changed during verification. Retry the request.",
    );
  const { snapshot, dropped, pending } = resolved;
  if (snapshot === recorded) return;
  localSkillSnapshots.set(config, { snapshot, pending });
  if (dropped.length) {
    const names = dropped.join(", ");
    const guidance =
      snapshot.provider === "codex"
        ? "They return once the same packages appear in the skill catalog."
        : "Reopen the thread once the same packages are available to use them.";
    logger?.warn(
      { skills: dropped, provider: snapshot.provider },
      `Recorded skills are unavailable: ${names}. This thread continues without them. ${guidance}`,
    );
  }
}

async function bundledSkillNames(
  provider: string,
  policy: SkillPolicy,
  options: SkillCaptureOptions,
  observed: Array<{ name: string; path: string }>,
): Promise<string[]> {
  if (provider !== "claude" || policy.mode !== "inherit" || !options.providerBuiltins) return [];
  const names = await options.providerBuiltins();
  // Plugin-qualified names are never bundled, and a package using the name would be enabled
  // by it, so both stay out.
  const bundled = names.filter(
    (name) => !name.includes(":") && !observed.some((skill) => packageNames(skill).includes(name)),
  );
  return [...new Set(bundled)].sort();
}

// Claude's skill allowlist matches a package's frontmatter name or its folder name.
function packageNames(skill: { name: string; path: string }): string[] {
  return [skill.name, path.basename(skill.path)];
}

/** Every name a Claude skill in the inventory claims; null when some claim is unknown. */
async function claimedSkillNames(
  inventory: SkillInventory,
  claudeRoots: SkillRoot[],
): Promise<Set<string> | null> {
  if (inventory.roots.some((root) => root.status === "error")) return null;
  const claimed = new Set<string>();
  for (const skill of inventory.skills) {
    if (!skill.providers.includes("claude")) continue;
    const names = await claimedNames(skill);
    if (!names) return null;
    for (const name of names) claimed.add(name);
  }
  // Claude lists custom commands as skills and its allowlist matches them by name.
  const commands = await commandNames(claudeRoots);
  if (!commands) return null;
  for (const name of commands) claimed.add(name);
  return claimed;
}

/**
 * Names of Claude custom commands: the commands folder beside each skill folder, and
 * commands folders inside plugins. A nested "dir/name.md" is listed as "dir:name", which
 * the allowlist matches by its bare suffix. Null when a folder cannot be read.
 */
async function commandNames(roots: SkillRoot[]): Promise<string[] | null> {
  const names: string[] = [];
  async function walk(directory: string, depth: number, inCommands: boolean): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      // ENOTDIR: a symlink to a file, such as a node_modules/.bin link.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (inCommands && entry.name.endsWith(".md") && !entry.isDirectory()) {
        names.push(entry.name.slice(0, -3));
        continue;
      }
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      // Inside a commands tree every folder is a command namespace, whatever its name.
      if (!inCommands && SKIPPED_FOLDERS.has(entry.name)) continue;
      // A commands tree deeper than the walk could hold an unseen claim.
      if (depth <= 0) {
        if (inCommands) throw new Error(`Commands nested too deeply under ${directory}`);
        continue;
      }
      await walk(full, depth - 1, inCommands || entry.name === "commands");
    }
  }
  try {
    for (const root of roots) {
      if (root.owner === "plugin") await walk(root.path, root.depth + 2, false);
      else await walk(path.join(path.dirname(root.path), "commands"), 3, true);
    }
  } catch {
    return null;
  }
  return names;
}

// Dependency and repository folders inside plugin checkouts never hold Claude commands.
const SKIPPED_FOLDERS = new Set(["node_modules", ".git"]);

/**
 * Names a skill can be enabled by. Inventory records a package it could not fully read
 * (symlinked files, size limits) under its folder name, so read the frontmatter name
 * directly; null when even that fails, because the claimed name is then unknown.
 */
async function claimedNames(skill: SkillInstallation): Promise<string[] | null> {
  if (!skill.issues.length) return packageNames(skill);
  try {
    const { name } = skillMetadata(await readFile(path.join(skill.path, "SKILL.md")));
    return [name, path.basename(skill.path)];
  } catch {
    return null;
  }
}
