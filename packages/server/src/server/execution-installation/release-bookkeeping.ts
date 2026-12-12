/**
 * Decides which paths a release may differ in from an installed source-batch commit without
 * dropping installed work. Source batches reach main as separate pull requests, then release
 * preparation folds their change fragments into the changelog and inventory and rewrites
 * every version. Those paths conflict with, or are absent from, a release that holds every
 * installed change. Each exception below proves that the release kept the installed content;
 * anything it cannot prove stays a refusal.
 */

const CHANGELOG = "VORTEO_CHANGELOG.md";
const INVENTORY = "docs/vorteo-customizations.md";
const LOCKFILE = "package-lock.json";
/** Matches scripts/lib/change-fragments.mjs. */
const FRAGMENT = /^changes\/(\d{4}-\d{2}-\d{2})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const REVIEW_HEADING = /^## Maintenance review[ \t]*$/m;
/** The only entry source batches write themselves (source-batches.ts, finalizeReleaseMetadata). */
const BATCH_ENTRY =
  /^## Unreleased - \d{4}-\d{2}-\d{2}\n\n### Maintenance\n\n- Combine \d+ source contributions; retain their release notes below$/;
const SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const REGULAR_FILE = "100644";

export interface ReleaseBookkeepingInput {
  /** Paths that conflict or that the release lacks. */
  files: readonly string[];
  base: string;
  release: string;
  mergeBases: readonly string[];
  /** File text at a commit, or undefined when absent. */
  read: (commit: string, file: string) => Promise<string | undefined>;
  /** Git file mode at a commit, or undefined when absent. */
  mode: (commit: string, file: string) => Promise<string | undefined>;
}

type Json = null | boolean | number | string | Json[] | JsonObject;
interface JsonObject {
  [key: string]: Json;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A manifest object, only in the canonical form the repository and npm write. Parsing
 * would otherwise hide text-only edits such as duplicate keys, number spellings or
 * indentation, so non-canonical text is refused rather than compared.
 */
function parseManifest(text: string | undefined): JsonObject | null {
  if (text === undefined) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!isObject(value) || JSON.stringify(value, null, 2) !== text.trimEnd()) return null;
    return value;
  } catch {
    return null;
  }
}

/**
 * Changelog entries with their own whitespace, split like reconcileReleaseNotes. The git
 * reader trims the file end, so the last entry gets back the separator the others carry;
 * only trailing whitespace at the very end of the file goes unchecked.
 */
function changelogEntries(text: string) {
  const start = text.search(/^## /m);
  if (start < 0) return null;
  const entries = `${text.slice(start).trimEnd()}\n\n`.split(/(?=^## )/m);
  return { intro: text.slice(0, start), entries };
}

const CATEGORY = /^### (.+?)\s*$/;

/** A fragment's changelog sections, parsed like scripts/lib/change-fragments.mjs. */
function fragmentSections(notes: string) {
  const sections: { heading: string | null; lines: string[] }[] = [];
  let current: { heading: string | null; lines: string[] } = { heading: null, lines: [] };
  for (const line of notes.split(/\r?\n/)) {
    const heading = CATEGORY.exec(line);
    if (heading) {
      sections.push(current);
      current = { heading: heading[1]!, lines: [] };
    } else current.lines.push(line);
  }
  sections.push(current);
  return sections
    .map(({ heading, lines }) => ({ heading, body: lines.join("\n").trim() }))
    .filter((section) => section.body);
}

/**
 * Whether the body occurs as consecutive whole lines of the entry under the same category:
 * the nearest preceding `###` heading, or none for uncategorized bullets, which release
 * preparation folds first.
 */
function filedUnder(entry: string, heading: string | null, body: string) {
  const lines = entry.split("\n");
  const needle = body.split("\n");
  let category: string | null = null;
  for (let start = 0; start + needle.length <= lines.length; start += 1) {
    const match = CATEGORY.exec(lines[start]!);
    if (match) category = match[1]!;
    if (category === heading && needle.every((line, offset) => lines[start + offset] === line))
      return true;
  }
  return false;
}

/**
 * The root, workspace and lock manifests with the release-managed fields removed: versions
 * and internal dependency pins, exactly what releaseMetadata and release preparation write.
 */
interface Manifests {
  files: Map<string, JsonObject>;
}

const byName = ([left]: [string, string], [right]: [string, string]) => left.localeCompare(right);

/** A dependency section's entries in file order, or null unless it maps names to pins. */
function dependencySection(value: Json | undefined): [string, string][] | null {
  if (value === undefined) return [];
  if (!isObject(value)) return null;
  const entries = Object.entries(value);
  // Assigning "__proto__" would set a prototype instead of a key; npm forbids the name.
  if (entries.some(([name, pin]) => typeof pin !== "string" || name === "__proto__")) return null;
  return entries as [string, string][];
}

/**
 * Removes an entry's version and masks its internal pins, after checking them exactly as
 * releaseMetadata does: the version equals the root version and every pin to another
 * workspace package is the generated one, "*" for a private manifest and the root version
 * otherwise. Anything else is not release-managed, so the layout is refused.
 */
function withoutInternalPins(
  entry: JsonObject,
  owner: string,
  names: ReadonlySet<string>,
  version: string,
  pin: string,
): JsonObject | null {
  if (entry.version !== version) return null;
  const copy: JsonObject = { ...entry };
  delete copy.version;
  for (const section of SECTIONS) {
    const entries = dependencySection(copy[section]);
    if (!entries) return null;
    if (copy[section] === undefined) continue;
    const kept: JsonObject = {};
    for (const [name, value] of entries) {
      const internal = names.has(name) && name !== owner;
      if (internal && value !== pin) return null;
      kept[name] = internal ? "<internal>" : value;
    }
    copy[section] = kept;
  }
  return copy;
}

/** The root version and workspace package names, or null when malformed. */
function layoutIdentity(raw: ReadonlyMap<string, JsonObject>) {
  const version = raw.get("package.json")?.version;
  if (typeof version !== "string") return null;
  const names = new Set<string>();
  for (const manifest of raw.values()) {
    if (typeof manifest.name !== "string") return null;
    names.add(manifest.name);
  }
  return { version, names };
}

/** The generated internal pin for a manifest: "*" when private, else the root version. */
function generatedPin(manifest: JsonObject, version: string) {
  return manifest.private === true ? "*" : version;
}

/** Root and workspace manifests without release-managed fields, or null when malformed. */
function strippedManifests(raw: ReadonlyMap<string, JsonObject>) {
  const identity = layoutIdentity(raw);
  if (!identity) return null;
  const { version, names } = identity;
  const files = new Map<string, JsonObject>();
  for (const [file, manifest] of raw) {
    const pin = generatedPin(manifest, version);
    const stripped = withoutInternalPins(manifest, manifest.name as string, names, version, pin);
    if (!stripped) return null;
    files.set(file, stripped);
  }
  return files;
}

/** The lockfile without release-managed fields, or null unless it matches the manifests. */
function strippedLock(lock: JsonObject | null, raw: ReadonlyMap<string, JsonObject>) {
  const identity = layoutIdentity(raw);
  if (!identity || !lock || lock.lockfileVersion !== 3 || !isObject(lock.packages)) return null;
  const { version, names } = identity;
  if (lock.version !== version) return null;
  const packages: JsonObject = { ...lock.packages };
  for (const [file, manifest] of raw) {
    const key = file === "package.json" ? "" : file.slice(0, -"/package.json".length);
    const entry = packages[key];
    if (!isObject(entry)) return null;
    // The lock declares exactly the manifest's dependencies, as releaseMetadata requires.
    for (const section of SECTIONS) {
      // Order is compared elsewhere; here only the declarations must agree.
      const declared = dependencySection(manifest[section])?.sort(byName);
      const locked = dependencySection(entry[section])?.sort(byName);
      if (!declared || !locked || JSON.stringify(declared) !== JSON.stringify(locked)) return null;
    }
    const pin = generatedPin(manifest, version);
    const stripped = withoutInternalPins(entry, manifest.name as string, names, version, pin);
    if (!stripped) return null;
    packages[key] = stripped;
  }
  const result: JsonObject = { ...lock, packages };
  delete result.version;
  return result;
}

export function createReleaseBookkeeping(input: ReleaseBookkeepingInput) {
  const { base, release, read, mode } = input;
  const manifestCache = new Map<string, Promise<Manifests | null>>();

  function manifests(commit: string) {
    let cached = manifestCache.get(commit);
    if (!cached) {
      cached = loadManifests(commit);
      manifestCache.set(commit, cached);
    }
    return cached;
  }

  /** Null when the commit's manifests are not the validated release layout. */
  async function loadManifests(commit: string): Promise<Manifests | null> {
    const root = parseManifest(await read(commit, "package.json"));
    const workspaces = root?.workspaces;
    if (
      !root ||
      !Array.isArray(workspaces) ||
      workspaces.some((item) => typeof item !== "string" || !/^[a-zA-Z0-9_@./-]+$/.test(item))
    )
      return null;
    const raw = new Map<string, JsonObject>([["package.json", root]]);
    for (const workspace of workspaces as string[]) {
      const manifest = parseManifest(await read(commit, `${workspace}/package.json`));
      if (!manifest) return null;
      raw.set(`${workspace}/package.json`, manifest);
    }
    const files = strippedManifests(raw);
    const lock = files && strippedLock(parseManifest(await read(commit, LOCKFILE)), raw);
    if (!files || !lock) return null;
    files.set(LOCKFILE, lock);
    return { files };
  }

  /**
   * Every field the installed side changed relative to a merge base holds the installed
   * value in the release. Only the top level ignores key order, the one order zod's
   * passthrough parse disturbed; nested reorders count as changes.
   */
  function preserved(
    ancestor: Json | undefined,
    installed: Json | undefined,
    target: Json | undefined,
    top: boolean,
  ): boolean {
    if (JSON.stringify(ancestor) === JSON.stringify(installed)) return true;
    if (isObject(ancestor) && isObject(installed) && isObject(target)) {
      if (!top) {
        const shared = (from: JsonObject, other: JsonObject) =>
          Object.keys(from).filter((key) => key in other);
        // Order can matter below the top level, as in conditional exports.
        if (JSON.stringify(shared(installed, target)) !== JSON.stringify(shared(target, installed)))
          return false;
        if (
          JSON.stringify(shared(ancestor, installed)) !==
          JSON.stringify(shared(installed, ancestor))
        )
          return JSON.stringify(installed) === JSON.stringify(target);
      }
      const keys = new Set([...Object.keys(ancestor), ...Object.keys(installed)]);
      for (const key of keys) {
        if (!preserved(ancestor[key], installed[key], target[key], false)) return false;
      }
      return true;
    }
    return JSON.stringify(installed) === JSON.stringify(target);
  }

  async function manifestKept(file: string) {
    const installed = await manifests(base);
    const target = await manifests(release);
    if (!installed?.files.has(file) || !target?.files.has(file)) return false;
    if (input.mergeBases.length === 0) return false;
    for (const ancestor of input.mergeBases) {
      const before = await manifests(ancestor);
      if (!before?.files.has(file)) return false;
      if (
        !preserved(before.files.get(file), installed.files.get(file), target.files.get(file), true)
      )
        return false;
    }
    return true;
  }

  /**
   * Consumed means the release deleted the fragment after folding it: every section's
   * lines appear whole and consecutive in a changelog entry the installed side lacks,
   * and its review is a whole inventory line the installed side lacks.
   */
  async function fragmentConsumed(file: string, match: RegExpExecArray) {
    if ((await mode(release, file)) !== undefined) return false;
    const text = await read(base, file);
    const installed = changelogEntries((await read(base, CHANGELOG)) ?? "");
    const target = changelogEntries((await read(release, CHANGELOG)) ?? "");
    const inventoryBefore = await read(base, INVENTORY);
    const inventory = await read(release, INVENTORY);
    if (!text || !installed || !target || inventoryBefore === undefined || !inventory) return false;
    const parts = text.split(REVIEW_HEADING);
    if (parts.length !== 2) return false;
    const [notes, review] = parts.map((part) => part.trim()) as [string, string];
    const sections = fragmentSections(notes);
    if (sections.length === 0 || !review) return false;
    const known = new Set(installed.entries);
    const added = target.entries.filter((entry) => !known.has(entry));
    const before = new Set(inventoryBefore.split("\n"));
    const reviewLine = `Maintenance review (${match[1]}): ${review.replace(/\s*\n\s*/g, " ")}`;
    return (
      sections.every(({ heading, body }) =>
        added.some((entry) => filedUnder(entry, heading, body)),
      ) && inventory.split("\n").some((line) => line === reviewLine && !before.has(line))
    );
  }

  async function changelogKept() {
    const installed = changelogEntries((await read(base, CHANGELOG)) ?? "");
    const target = changelogEntries((await read(release, CHANGELOG)) ?? "");
    if (!installed || !target || installed.intro !== target.intro) return false;
    const kept = new Set(target.entries);
    return installed.entries.every((entry) => kept.has(entry) || BATCH_ENTRY.test(entry.trimEnd()));
  }

  async function bookkept(file: string) {
    const installedMode = await mode(base, file);
    if (installedMode !== undefined && installedMode !== REGULAR_FILE) return false;
    const fragment = FRAGMENT.exec(file);
    if (fragment) return installedMode === REGULAR_FILE && fragmentConsumed(file, fragment);
    if ((await mode(release, file)) !== REGULAR_FILE || installedMode !== REGULAR_FILE)
      return false;
    if (file === CHANGELOG) return changelogKept();
    return manifestKept(file);
  }

  return {
    /** The paths whose installed content the release is not proven to keep. */
    async unpreserved(): Promise<string[]> {
      const left: string[] = [];
      for (const file of input.files) if (!(await bookkept(file))) left.push(file);
      return left;
    },
  };
}
