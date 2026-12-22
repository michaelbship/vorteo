import { readdir } from "node:fs/promises";
import path from "node:path";
import type {
  InstallationSkill,
  SkillInstallation,
  SkillPolicy,
  SkillSnapshot,
} from "@getpaseo/protocol/skill-library";
import type { AgentSessionConfig } from "../../agent/agent-sdk-types.js";
import { inventorySkills, missing, readPackage } from "./inventory.js";
import { resolveBundledSkillsDir } from "./paths.js";
import { sessionSkillSnapshot } from "./policy.js";

/**
 * Skill content a running thread may take up without being recreated. Both sources change only by
 * a deliberate act: an approved install replaces the release's own skills (`shipped`), and explicit
 * owner apply passes the installation's shared library (`shared`). Automatic pre-turn refresh
 * passes `shared: null` so only Vorteo's built-in release skills refresh automatically while
 * editable shared/personal skills stay steady on existing threads until explicitly applied.
 */
export interface TrustedSkillContent {
  /** Package hash of each skill the running release ships, by folder name. */
  readonly shipped: ReadonlyMap<string, string>;
  /**
   * Shared definitions this thread's environment and project may use. Null during automatic
   * release-only refresh, off an installation, or when the settings authority cannot be read, so
   * only shipped release content is trusted then.
   */
  readonly shared: readonly InstallationSkill[] | null;
}

export interface SkillSelectionChange {
  readonly change: "added" | "updated" | "removed";
  readonly name: string;
  /** Source commit of a shared skill when recorded, otherwise the package hash; shortened. */
  readonly version: string;
}

export interface SkillSnapshotRefresh {
  readonly snapshot: SkillSnapshot;
  readonly changes: readonly SkillSelectionChange[];
}

export interface SkillRefreshOutcome {
  /** The thread's selection with deliberate changes taken up, or null when none apply. */
  readonly refresh: SkillSnapshotRefresh | null;
  /** False when a required source could not be read, so the next turn should check again. */
  readonly complete: boolean;
}

/** What the agent manager needs to bring a running thread's skills up to date. */
export interface SkillRefresher {
  /** Changes whenever this daemon applies a relevant managed skill change. */
  generation(): number;
  refresh(config: AgentSessionConfig): Promise<SkillRefreshOutcome>;
}

interface RefreshOptions {
  home?: string;
  /** The CODEX_HOME the session runs with, as at capture. */
  codexHome?: string;
  /** The HOME an Antigravity session runs with, as at capture. */
  antigravityHome?: string;
}

const INHERITED_SKILLS: SkillPolicy = { mode: "inherit", include: [], exclude: [] };

/**
 * A thread's recorded skill selection with trusted changes taken up, or null when there are none.
 * A pinned skill whose files now hold trusted content is pinned to that content. Under an
 * inherited policy, a trusted Claude skill that is not yet selected is added unless the profile
 * excludes it or another package uses its name.
 *
 * Everything else stays as recorded. A pinned skill edited, replaced or removed by anything other
 * than a trusted source refuses the whole refresh, so the turn's own check still stops it
 * ("changed after launch").
 *
 * When `trusted.shared` is provided (explicit apply), a pinned personal skill the shared library
 * no longer offers this thread is dropped. When `trusted.shared` is null (automatic release-only
 * refresh), personal/shared skills are never automatically added, edited, or dropped.
 */
export async function refreshSkillSnapshot(
  config: AgentSessionConfig,
  trusted: TrustedSkillContent,
  options: RefreshOptions = {},
): Promise<SkillSnapshotRefresh | null> {
  const snapshot = sessionSkillSnapshot(config);
  if (!snapshot) return null;
  const observed = await observedSkills(config.cwd, snapshot.provider, options);
  if (!observed) return null;
  const selection = await updatedSelection(snapshot, observed, trusted);
  if (!selection) return null;
  const { skills, changes } = selection;
  const policy = config.profileLaunch?.profile.skillPolicy ?? INHERITED_SKILLS;
  if (policy.mode === "inherit" && snapshot.provider === "claude") {
    for (const addition of additions(observed, trusted, policy.exclude)) {
      if (alreadySelected(skills, snapshot, addition)) continue;
      skills.push(pinOf(addition));
      changes.push(describeChange("added", addition, trusted));
    }
  }
  if (!changes.length) return null;
  return {
    snapshot: { ...snapshot, capturedAt: new Date().toISOString(), skills },
    changes,
  };
}

/** Package hash of each skill the running release ships, by folder name. */
export async function shippedSkillHashes(
  bundle: string = resolveBundledSkillsDir(),
): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  const entries = await readdir(bundle, { withFileTypes: true }).catch((error: unknown) => {
    if (missing(error)) return [];
    throw error;
  });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    // The startup sync copies file contents without modes, so a shipped executable file would
    // never match its installed copy; no shipped skill has one.
    hashes.set(entry.name, (await readPackage(path.join(bundle, entry.name))).hash);
  }
  return hashes;
}

/** The line a thread shows when it takes up changed skills. */
export function describeSkillChanges(changes: readonly SkillSelectionChange[]): string {
  const items = changes.map((item) =>
    item.change === "removed"
      ? `${item.name} removed`
      : `${item.name} ${item.change} (version ${item.version})`,
  );
  return `Skills changed for this thread: ${items.join(", ")}.`;
}

interface TrustedPackage {
  identity: string;
  name: string;
  path: string;
  sha256: string;
  folder: string;
}

/**
 * The package as a selection entry, when its content is trusted for its folder and no other
 * package the provider lists uses its name with different content.
 */
function trustedPackage(
  skill: SkillInstallation,
  trusted: TrustedSkillContent,
  observed: readonly SkillInstallation[],
): TrustedPackage | null {
  const sha256 = skill.sha256;
  if (sha256 === null || skill.issues.length) return null;
  const folder = path.basename(installedPath(skill));
  const fromRelease = skill.owner === "vorteo" && trusted.shipped.get(folder) === sha256;
  const fromLibrary =
    skill.owner === "personal" &&
    trusted.shared !== null &&
    trusted.shared.some((definition) => definition.name === folder && definition.sha256 === sha256);
  if (!fromRelease && !fromLibrary) return null;
  const clash = observed.some((other) => other.name === skill.name && other.sha256 !== sha256);
  if (clash) return null;
  return { identity: skill.identity, name: skill.name, path: installedPath(skill), sha256, folder };
}

interface Selection {
  skills: SkillSnapshot["skills"];
  changes: SkillSelectionChange[];
}

/** The packages the provider lists, or null when a root could not be read, as at capture. */
async function observedSkills(
  cwd: string,
  provider: string,
  options: RefreshOptions,
): Promise<SkillInstallation[] | null> {
  const codexHome = provider === "codex" ? options.codexHome : undefined;
  const antigravityHome = provider === "antigravity" ? options.antigravityHome : undefined;
  const inventory = await inventorySkills({
    home: options.home,
    cwd,
    ...(codexHome ? { codexHome } : {}),
    ...(antigravityHome ? { antigravityHome } : {}),
  });
  // A root that could not be read may hide a clashing package.
  if (inventory.roots.some((root) => root.status === "error")) return null;
  return inventory.skills.filter((skill) => skill.providers.includes(provider));
}

/** The recorded selection with trusted updates pinned; null when a package changed otherwise. */
async function updatedSelection(
  snapshot: SkillSnapshot,
  observed: readonly SkillInstallation[],
  trusted: TrustedSkillContent,
): Promise<Selection | null> {
  const selection: Selection = { skills: [], changes: [] };
  for (const pinned of snapshot.skills) {
    const current = observed.find((skill) => installedPath(skill) === pinned.path);
    if (current && withdrawn(current, trusted)) {
      const version = pinned.sha256.slice(0, 7);
      selection.changes.push({ change: "removed", name: pinned.name, version });
      continue;
    }
    if (await unchanged(pinned, current)) {
      selection.skills.push(pinned);
      continue;
    }
    const update = current ? trustedPackage(current, trusted, observed) : null;
    if (!update) return null;
    selection.skills.push(pinOf(update));
    selection.changes.push(describeChange("updated", update, trusted));
  }
  return selection;
}

/** A personal package whose folder name the shared library no longer offers this thread. */
function withdrawn(skill: SkillInstallation, trusted: TrustedSkillContent): boolean {
  if (skill.owner !== "personal" || trusted.shared === null) return false;
  const folder = path.basename(installedPath(skill));
  return !trusted.shared.some((definition) => definition.name === folder);
}

async function unchanged(
  pinned: SkillSnapshot["skills"][number],
  current: SkillInstallation | undefined,
): Promise<boolean> {
  if (current) return current.sha256 === pinned.sha256;
  // Not under an inventoried root: read the recorded folder itself.
  return (await packageHash(pinned.path)) === pinned.sha256;
}

function alreadySelected(
  skills: SkillSnapshot["skills"],
  snapshot: SkillSnapshot,
  addition: TrustedPackage,
): boolean {
  if (skills.some((skill) => skill.name === addition.name || skill.path === addition.path))
    return true;
  // A bundled Claude skill of that name was kept by name; a package must not take it over.
  return snapshot.builtins?.includes(addition.name) === true;
}

/**
 * Trusted packages the profile does not exclude. As at capture, excluding one identity also
 * excludes every package with the same content.
 */
function additions(
  observed: readonly SkillInstallation[],
  trusted: TrustedSkillContent,
  exclude: readonly string[],
): TrustedPackage[] {
  const excludedHashes = new Set(
    observed.filter((skill) => exclude.includes(skill.identity)).map((skill) => skill.sha256),
  );
  const found: TrustedPackage[] = [];
  for (const skill of observed) {
    const candidate = trustedPackage(skill, trusted, observed);
    if (candidate && !excludedHashes.has(candidate.sha256)) found.push(candidate);
  }
  return found;
}

function pinOf(skill: TrustedPackage): SkillSnapshot["skills"][number] {
  return { identity: skill.identity, name: skill.name, path: skill.path, sha256: skill.sha256 };
}

function describeChange(
  change: SkillSelectionChange["change"],
  skill: TrustedPackage,
  trusted: TrustedSkillContent,
): SkillSelectionChange {
  const definition = trusted.shared?.find(
    (item) => item.name === skill.folder && item.sha256 === skill.sha256,
  );
  const version = definition?.source?.revision ?? skill.sha256;
  return { change, name: skill.name, version: version.slice(0, 7) };
}

/** Where capture pins a package: its resolved folder, so a discovery link pins its target. */
function installedPath(skill: SkillInstallation): string {
  return skill.resolvedPath ?? skill.path;
}

async function packageHash(directory: string): Promise<string | null> {
  try {
    return (await readPackage(directory)).hash;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
