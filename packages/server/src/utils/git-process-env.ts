import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { devNull } from "node:os";
import { promisify } from "node:util";
import { repositoryCommandsAllowed, withoutDaemonSecrets } from "./repository-commands.js";

const hardenedGitEnvStorage = new AsyncLocalStorage<boolean>();

/**
 * Forces full `gitProcessEnv` repository-program blocking (hooks, fsmonitor, filters, diff/merge
 * drivers, attributes, sshCommand, credential helpers) for all git commands spawned within
 * `operation`, even when `PASEO_REPOSITORY_COMMANDS` is left at its default `"run"` mode.
 */
export function runWithHardenedGitEnv<T>(operation: () => T): T {
  return hardenedGitEnvStorage.run(true, operation);
}

/**
 * The environment for every git command the daemon and its helpers run.
 *
 * git runs programs a repository can choose: hooks (a tracked folder once `core.hooksPath`
 * points at it, as husky and lefthook arrange), clean, smudge and process filters, diff and
 * merge drivers, `core.sshCommand`, credential helpers, editors, pagers, `uploadpack`, submodule
 * update commands, and any of these pulled in through `include` or `includeIf`. They inherit
 * git's environment, so:
 *
 * - always: git gets the daemon's environment without the daemon's own secrets;
 * - when repository commands are off (`PASEO_REPOSITORY_COMMANDS=off`): git also gets
 *   configuration through `GIT_CONFIG_COUNT`, which outranks the repository's own config, so
 *   that no program the repository's config or attributes name can run. The owner's global and
 *   system values stay in force.
 */

const execFileAsync = promisify(execFile);

/** git's well-known hash of the empty tree; attributes are read from it instead of the checkout. */
export const EMPTY_TREE_OBJECT = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** Settings that hold whatever the repository says. */
const FIXED_OVERRIDES: ReadonlyArray<readonly [string, string]> = [
  ["core.hooksPath", devNull],
  ["core.fsmonitor", "false"],
  ["core.pager", "cat"],
  ["core.editor", ":"],
  ["sequence.editor", ":"],
  ["protocol.ext.allow", "never"],
  ["submodule.recurse", "false"],
  ["safe.bareRepository", "explicit"],
  ["commit.gpgSign", "false"],
  ["tag.gpgSign", "false"],
];

type GitConfigScope = "system" | "global" | "local" | "worktree" | "command" | string;

interface GitConfigEntry {
  scope: GitConfigScope;
  key: string;
  value: string | null;
}

/** Keys whose value names a program, and the neutral value that replaces a repository's choice. */
const PROGRAM_KEYS: ReadonlyArray<{
  pattern: RegExp;
  neutral: string | "owner-or-reset" | "refuse";
}> = [
  { pattern: /^filter\..+\.(clean|smudge)$/, neutral: "cat" },
  { pattern: /^filter\..+\.process$/, neutral: "" },
  { pattern: /^diff\..+\.(command|textconv)$/, neutral: "" },
  { pattern: /^diff\.external$/, neutral: "" },
  { pattern: /^merge\..+\.driver$/, neutral: "false" },
  // git uses the first matching value of these, so an override cannot replace the repository's.
  { pattern: /^remote\..+\.uploadpack$/, neutral: "refuse" },
  { pattern: /^remote\..+\.receivepack$/, neutral: "refuse" },
  { pattern: /^core\.gitproxy$/, neutral: "refuse" },
  { pattern: /^submodule\..+\.update$/, neutral: "checkout" },
  // GIT_ATTR_SOURCE neutralizes tracked .gitattributes, while core.attributesFile is still read.
  { pattern: /^core\.attributesfile$/, neutral: "owner-or-reset" },
  { pattern: /^core\.sshcommand$/, neutral: "owner-or-reset" },
  { pattern: /^core\.askpass$/, neutral: "owner-or-reset" },
  { pattern: /^credential\.(.+\.)?helper$/, neutral: "owner-or-reset" },
  { pattern: /^gpg\.(.+\.)?program$/, neutral: "owner-or-reset" },
];

const REPOSITORY_SCOPES = new Set<GitConfigScope>(["local", "worktree"]);
const OWNER_SCOPES = new Set<GitConfigScope>(["system", "global", "command"]);

export class RepositoryGitProgramError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(
      `The repository's own git config sets ${key}, which names a program git would run; this installation does not run repository commands. Remove the setting to use the repository.`,
    );
    this.name = "RepositoryGitProgramError";
    this.key = key;
  }
}

/** Parses `git config --list --show-scope -z`: `scope\0key\nvalue\0`, or `scope\0key\0`. */
export function parseGitConfigList(output: string): GitConfigEntry[] {
  const fields = output.split("\0");
  const entries: GitConfigEntry[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const scope = fields[index]!;
    const record = fields[index + 1]!;
    const newline = record.indexOf("\n");
    entries.push(
      newline === -1
        ? { scope, key: record, value: null }
        : { scope, key: record.slice(0, newline), value: record.slice(newline + 1) },
    );
  }
  return entries;
}

/**
 * Overrides for every program-naming key the repository's own config sets. A key the owner also
 * sets keeps the owner's values; for multi-valued keys an empty first value clears the list.
 */
export function repositoryProgramOverrides(
  entries: readonly GitConfigEntry[],
): Array<[string, string]> {
  const overrides: Array<[string, string]> = [];
  const handled = new Set<string>();
  for (const entry of entries) {
    if (!REPOSITORY_SCOPES.has(entry.scope) || handled.has(entry.key)) continue;
    const rule = PROGRAM_KEYS.find(({ pattern }) => pattern.test(entry.key.toLowerCase()));
    if (!rule) continue;
    handled.add(entry.key);
    if (rule.neutral === "refuse") throw new RepositoryGitProgramError(entry.key);
    if (rule.neutral !== "owner-or-reset") {
      overrides.push([entry.key, rule.neutral]);
      continue;
    }
    const ownerValues = entries
      .filter((owner) => owner.key === entry.key && OWNER_SCOPES.has(owner.scope))
      .map((owner) => owner.value ?? "");
    overrides.push(
      [entry.key, ""],
      ...ownerValues.map((value): [string, string] => [entry.key, value]),
    );
  }
  return overrides;
}

function appendGitConfig(
  env: NodeJS.ProcessEnv,
  entries: ReadonlyArray<readonly [string, string]>,
): void {
  const existing = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10);
  let count = Number.isInteger(existing) && existing > 0 ? existing : 0;
  for (const [key, value] of entries) {
    env[`GIT_CONFIG_KEY_${count}`] = key;
    env[`GIT_CONFIG_VALUE_${count}`] = value;
    count += 1;
  }
  env.GIT_CONFIG_COUNT = String(count);
}

/** The fixed part of the off-mode environment, applied before the repository's config is read. */
function withFixedGitProtections(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const protectedEnv = { ...env };
  appendGitConfig(protectedEnv, FIXED_OVERRIDES);
  // Attributes come from the empty tree, so tracked .gitattributes cannot name a driver.
  protectedEnv.GIT_ATTR_SOURCE = EMPTY_TREE_OBJECT;
  protectedEnv.GIT_EDITOR = ":";
  protectedEnv.GIT_SEQUENCE_EDITOR = ":";
  protectedEnv.GIT_PAGER = "cat";
  delete protectedEnv.GIT_EXTERNAL_DIFF;
  return protectedEnv;
}

export interface GitProcessEnvOptions {
  /** Where git will run; the repository whose config is checked. */
  cwd?: string;
  /** The environment git would otherwise get; defaults to the daemon's. */
  env?: NodeJS.ProcessEnv;
  /** The git executable, when the caller does not use `git` from PATH. */
  gitPath?: string;
  /** How the command names its repository when not by `cwd`: `["-C", dir]` or `["--git-dir", dir]`. */
  locationArgs?: readonly string[];
}

/** The environment for one git command. See the module comment. */
export async function gitProcessEnv(
  options: GitProcessEnvOptions = {},
): Promise<NodeJS.ProcessEnv> {
  const base = withoutDaemonSecrets({ ...(options.env ?? process.env) });
  if (!hardenedGitEnvStorage.getStore() && repositoryCommandsAllowed()) return base;
  const fixed = withFixedGitProtections(base);
  // Listing config runs no program; includes are read, and their keys report the including scope.
  const { stdout } = await execFileAsync(
    options.gitPath ?? "git",
    [...(options.locationArgs ?? []), "config", "--list", "--show-scope", "-z"],
    { cwd: options.cwd, env: fixed, maxBuffer: 4 * 1024 * 1024 },
  ).catch((error: unknown) => {
    // A missing folder or git binary leaves only the fixed protections (hooks and attributes
    // stay off); the git command itself then fails on its own. Any other failure is raised.
    if (isNoRepositoryError(error)) return { stdout: "" };
    throw error;
  });
  appendGitConfig(fixed, repositoryProgramOverrides(parseGitConfigList(stdout)));
  return fixed;
}

function isNoRepositoryError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === 128)
  );
}
