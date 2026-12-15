import { chmod, lstat, mkdir, readlink, stat, symlink, unlink } from "node:fs/promises";
import path from "node:path";

export const DEFAULT_ISOLATED_HOME_ALLOWLIST = [
  ".agents",
  ".local/bin",
  ".nix-profile",
  ".cache",
  ".npm",
  ".pki",
  ".npmrc",
  ".yarnrc.yml",
  ".netrc",
  ".ssh",
  ".config/gh",
  ".config/chromium",
  ".config/chromium-headless",
  ".config/glib-2.0",
  ".config/go",
  ".config/google-chrome-for-testing",
  ".config/systemd",
] as const;

const HARD_BLOCKED_PREFIXES = [
  ".local/share",
  ".gemini",
  ".config/antigravity",
  ".claude",
  ".codex",
  ".paseo",
  ".gitconfig",
] as const;

export interface BootstrapIsolatedHomeOptions {
  accountDir: string;
  realHome: string;
  allowlist?: readonly string[];
}

export interface BootstrapIsolatedHomeResult {
  gitConfigGlobal?: string;
  heavyQueueDir: string;
}

function normalizeAllowedEntry(entry: string): string | null {
  if (!entry || entry.includes("\0") || entry.includes("\\")) {
    return null;
  }
  if (/^[A-Za-z]:/.test(entry) || path.posix.isAbsolute(entry) || path.isAbsolute(entry)) {
    return null;
  }

  const normalized = path.posix.normalize(entry).replace(/\/+$/, "");
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    return null;
  }

  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }

  if (normalized === ".config" || (segments[0] === ".local" && normalized !== ".local/bin")) {
    return null;
  }

  for (const blocked of HARD_BLOCKED_PREFIXES) {
    if (normalized === blocked || normalized.startsWith(`${blocked}/`)) {
      return null;
    }
  }

  return normalized;
}

function isWithinRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function pathExistsLstat(target: string): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

async function ensureRealSingleDirectory(dirPath: string): Promise<void> {
  try {
    const info = await lstat(dirPath);
    if (!info.isDirectory()) {
      throw new Error(`Expected ${dirPath} to be a real directory, not a symlink or file.`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    await mkdir(dirPath, { recursive: true, mode: 0o700 });
    if (!(await lstat(dirPath)).isDirectory()) throw error;
  }
  await chmod(dirPath, 0o700);
}

async function ensureAccountRoot(accountDir: string): Promise<void> {
  try {
    const info = await lstat(accountDir);
    if (!info.isDirectory()) {
      throw new Error(`Expected ${accountDir} to be a real directory, not a symlink or file.`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    await mkdir(accountDir, { recursive: true, mode: 0o700 });
  }
  await chmod(accountDir, 0o700);
}

async function ensureParentDirectories(
  accountDir: string,
  parentSegments: readonly string[],
): Promise<void> {
  let current = accountDir;
  for (const segment of parentSegments) {
    current = path.join(current, segment);
    await ensureRealSingleDirectory(current);
  }
}

async function prepareLocalDirectory(accountDir: string, realHome: string): Promise<void> {
  const localDir = path.join(accountDir, ".local");
  try {
    const target = await readlink(localDir);
    // Existing managed accounts can still have the old link to the entire machine directory.
    if (path.resolve(accountDir, target) === path.join(realHome, ".local")) {
      await unlink(localDir);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "EINVAL") throw error;
  }
  await ensureRealSingleDirectory(localDir);
}

/**
 * Prepares an isolated HOME directory for a provider account by ensuring `accountDir` and
 * its `.config` and `.local` exist as real directories (`0o700`), symlinking safe allowlisted entries
 * from `realHome`, and returning machine paths that would otherwise resolve under the isolated HOME.
 */
export async function bootstrapIsolatedHome(
  options: BootstrapIsolatedHomeOptions,
): Promise<BootstrapIsolatedHomeResult> {
  const allowlist = options.allowlist ?? DEFAULT_ISOLATED_HOME_ALLOWLIST;
  const resolvedAccountDir = path.resolve(options.accountDir);
  const resolvedRealHome = path.resolve(options.realHome);
  const relFromRealHome = path
    .relative(resolvedRealHome, resolvedAccountDir)
    .split(path.sep)
    .join("/");

  const BLOCKED_OVERLAP_PREFIXES = [".config", ".gemini", ".claude", ".codex", ".gitconfig"];
  const firstSegment = relFromRealHome.split("/")[0] ?? "";
  const overlapsBlockedOrAllowlisted =
    isWithinRoot(resolvedRealHome, resolvedAccountDir) &&
    (BLOCKED_OVERLAP_PREFIXES.includes(firstSegment) ||
      allowlist.some((entry) => {
        const normalized = normalizeAllowedEntry(entry);
        return (
          normalized !== null &&
          (relFromRealHome === normalized || relFromRealHome.startsWith(`${normalized}/`))
        );
      }));

  if (
    resolvedAccountDir === resolvedRealHome ||
    isWithinRoot(resolvedAccountDir, resolvedRealHome) ||
    overlapsBlockedOrAllowlisted
  ) {
    throw new Error("accountDir must be an isolated directory outside realHome");
  }

  await ensureAccountRoot(resolvedAccountDir);
  await ensureRealSingleDirectory(path.join(resolvedAccountDir, ".config"));
  await prepareLocalDirectory(resolvedAccountDir, resolvedRealHome);

  for (const entry of allowlist) {
    const normalized = normalizeAllowedEntry(entry);
    if (!normalized) continue;

    const segments = normalized.split("/");
    const srcPath = path.join(resolvedRealHome, ...segments);
    const destPath = path.join(resolvedAccountDir, ...segments);
    if (!isWithinRoot(resolvedRealHome, srcPath) || !isWithinRoot(resolvedAccountDir, destPath)) {
      continue;
    }

    if (!(await pathExistsLstat(srcPath))) continue;
    if (await pathExistsLstat(destPath)) continue;

    await ensureParentDirectories(resolvedAccountDir, segments.slice(0, -1));
    try {
      await symlink(srcPath, destPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
    }
  }

  // Older queue scripts resolve their default from HOME before following any symlinks.
  const heavyQueueDir = path.join(
    resolvedRealHome,
    ".local",
    "share",
    "vorteo-host",
    "state",
    "heavy-jobs",
  );
  const gitConfigPath = path.join(resolvedRealHome, ".gitconfig");
  try {
    await stat(gitConfigPath);
    return { gitConfigGlobal: gitConfigPath, heavyQueueDir };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { heavyQueueDir };
    }
    throw error;
  }
}
