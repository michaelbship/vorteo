import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

// Windows makes directory symlinks only with Developer Mode; a junction needs no privilege.
const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

export interface LinkDaemonSkillsOptions {
  /**
   * Create the account config folder (`0o700`) if missing. Used only for model gateway accounts,
   * which authenticate via their key helper on first turn instead of an interactive sign-in that
   * creates the folder ahead of time.
   */
  createIfMissing?: boolean;
}

/**
 * Claude Code lists personal skills only from its config folder, and a thread on an account runs
 * with CLAUDE_CONFIG_DIR set to the account's own folder. Vorteo's skills, the installation's
 * shared skills and the daemon user's own skills are all in the daemon user's ~/.claude/skills, so
 * each gets a link of the same name in the account's skills folder, and the link follows its skill
 * as Vorteo updates it.
 *
 * A link is this function's own when its stored target is exactly the daemon's skill folder of the
 * same name, and it is removed only once that folder is gone. Any other entry, including the
 * account's own skill of the same name and Claude's own synced skills, is never replaced or removed.
 */
export async function linkDaemonSkillsIntoClaudeAccount(
  configDir: string,
  options: LinkDaemonSkillsOptions = {},
): Promise<void> {
  const home = os.homedir();
  let config = await realpathIfPresent(configDir);
  if (config === null) {
    if (!options.createIfMissing) {
      // An account that has never signed in has no folder yet; Claude creates it with its own modes.
      return;
    }
    await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
    config = await realpathIfPresent(configDir);
    if (config === null) return;
  }
  if (config === (await realpathIfPresent(path.join(home, ".claude")))) return;
  const accountSkills = path.join(config, "skills");
  await fs.mkdir(accountSkills).catch(expected(["EEXIST"], undefined));
  // A skills folder that is a link or a file was arranged by its owner.
  if (!(await fs.lstat(accountSkills)).isDirectory()) return;
  const daemonSkills = path.join(home, ".claude", "skills");
  for (const name of await skillFolderNames(daemonSkills)) {
    await fs
      .symlink(path.join(daemonSkills, name), path.join(accountSkills, name), LINK_TYPE)
      .catch(expected(["EEXIST"], undefined));
  }
  await removeStaleLinks(accountSkills, daemonSkills);
}

/** Folders, or links to folders, that hold a SKILL.md: what Claude lists as a skill. */
async function skillFolderNames(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory).catch(expected(["ENOENT"], []));
  const names: string[] = [];
  for (const name of entries) {
    const instructions = await fs
      .stat(path.join(directory, name, "SKILL.md"))
      .catch(expected(["ENOENT", "ENOTDIR"], null));
    if (instructions?.isFile()) names.push(name);
  }
  return names;
}

async function removeStaleLinks(accountSkills: string, daemonSkills: string): Promise<void> {
  for (const entry of await fs.readdir(accountSkills, { withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const link = path.join(accountSkills, entry.name);
    const rawTarget = await fs.readlink(link);
    const own = path.resolve(path.dirname(link), rawTarget) === path.join(daemonSkills, entry.name);
    if (!own) continue;
    const target = await fs.stat(link).catch(expected(["ENOENT"], null));
    if (target !== null) continue;
    await fs.unlink(link).catch(expected(["ENOENT"], undefined));
  }
}

async function realpathIfPresent(directory: string): Promise<string | null> {
  return fs.realpath(directory).catch(expected(["ENOENT"], null));
}

/** Turns the listed filesystem error codes into `fallback`; any other error is rethrown. */
function expected<T>(codes: readonly string[], fallback: T): (error: unknown) => T {
  return (error) => {
    if (error instanceof Error && "code" in error && codes.some((code) => code === error.code))
      return fallback;
    throw error;
  };
}
