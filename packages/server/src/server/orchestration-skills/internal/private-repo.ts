import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  PrivateSkillsRepoConfigSchema,
  type PrivateSkillsRepoCliStatus,
  type PrivateSkillsRepoConfig,
  type PrivateSkillsRepoConflict,
  type PrivateSkillsRepoConnectInput,
  type PrivateSkillsRepoForge,
  type PrivateSkillsRepoProposeChangeInput,
  type PrivateSkillsRepoProposeChangeResult,
  type PrivateSkillsRepoStatus,
  type PrivateSkillsRepoSyncSummary,
  type PrivateSkillsRepoSyncedSkill,
  SkillSourceSchema,
  type SkillSource,
} from "@getpaseo/protocol/skill-library";
import { findExecutable } from "../../../executable-resolution/executable-resolution.js";
import { probeHostViaCliAuthStatus } from "../../../services/forge-cli-command.js";
import { gitProcessEnv } from "../../../utils/git-process-env.js";
import { runGitCommand, type RunGitCommand } from "../../../utils/run-git-command.js";
import { execCommand } from "../../../utils/spawn.js";
import {
  missing,
  packageHash,
  readPackage,
  RECEIPT,
  skillMetadata,
  SkillLibraryError,
  type SkillFiles,
} from "./inventory.js";

const STATE_FILE = "private-repo.json";
const LOCK_FILE = "private-repo.lock";
const SAFE_SKILL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const SAFE_BRANCH_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/;
const SAFE_OWNER_REPO = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;
const SAFE_HOST = /^[a-zA-Z0-9][a-zA-Z0-9.-]*(?::[0-9]{1,5})?$/;
const SHA40_RE = /^[a-f0-9]{40}$/;
const URL_RE = /https?:\/\/[^\s<>")]+/;
const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";
const GIT_NON_INTERACTIVE_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
};

const StoredSyncedSkillSchema = z.object({
  name: z.string().min(1),
  directory: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.string().regex(SHA40_RE),
  targetPath: z.string().min(1),
});
type StoredSyncedSkill = z.infer<typeof StoredSyncedSkillSchema>;

const StoredPrivateRepoStateSchema = z.object({
  version: z.literal(1),
  config: PrivateSkillsRepoConfigSchema.nullable(),
  lastSyncedAt: z.string().nullable(),
  lastSyncedRevision: z.string().regex(SHA40_RE).nullable(),
  lastError: z.string().nullable(),
  syncedSkills: z.array(StoredSyncedSkillSchema),
});
type StoredPrivateRepoState = z.infer<typeof StoredPrivateRepoStateSchema>;

export interface PrivateSkillsRepoDeps {
  runGit?: RunGitCommand;
  findExecutable?: (name: string) => Promise<string | null>;
  probeCliAuth?: (options: { cli: string; host: string }) => Promise<boolean>;
  execCli?: (
    binary: string,
    args: string[],
    options: { cwd: string; timeout?: number },
  ) => Promise<{ stdout: string; stderr: string }>;
  allowLocalRemotes?: boolean;
  now?: () => Date;
}

export interface PrivateSkillsRepoOperationResult {
  status: PrivateSkillsRepoStatus;
  sync: PrivateSkillsRepoSyncSummary | null;
  changedSkills: boolean;
}

interface ParsedRepoTarget {
  repository: string;
  remoteUrl: string;
  forge: PrivateSkillsRepoForge;
  host: string;
}

interface ScannedRepoSkill {
  name: string;
  directory: string;
  files: SkillFiles;
  hash: string;
}

function emptyState(): StoredPrivateRepoState {
  return {
    version: 1,
    config: null,
    lastSyncedAt: null,
    lastSyncedRevision: null,
    lastError: null,
    syncedSkills: [],
  };
}

function defaultHostForForge(forge: PrivateSkillsRepoForge): string {
  if (forge === "gitlab") return "gitlab.com";
  if (forge === "gitea") return "codeberg.org";
  return "github.com";
}

function inferForgeFromHost(host: string): PrivateSkillsRepoForge {
  const lower = host.toLowerCase();
  if (lower === "github.com" || lower.endsWith(".github.com") || lower.includes("github")) {
    return "github";
  }
  if (lower === "gitlab.com" || lower.includes("gitlab")) {
    return "gitlab";
  }
  if (lower === "codeberg.org" || lower.includes("gitea") || lower.includes("forgejo")) {
    return "gitea";
  }
  return "git";
}

function assertCleanSingleLine(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new SkillLibraryError("invalid_input", `${label} is required.`);
  if (trimmed.startsWith("-")) {
    throw new SkillLibraryError("invalid_input", `${label} cannot start with "-".`);
  }
  if (trimmed.includes("\0") || /[\r\n\t\s]/.test(trimmed)) {
    throw new SkillLibraryError("invalid_input", `${label} cannot contain whitespace.`);
  }
  return trimmed;
}

export function validateBranchName(input: string | undefined): string {
  const branch = input === undefined ? "main" : assertCleanSingleLine(input, "Branch name");
  if (
    !SAFE_BRANCH_NAME.test(branch) ||
    branch.includes("..") ||
    branch.includes("//") ||
    branch.endsWith("/") ||
    branch.endsWith(".lock")
  ) {
    throw new SkillLibraryError(
      "invalid_input",
      "Branch name contains unsupported characters or sequences.",
    );
  }
  return branch;
}

export function validateSkillsSubpath(input: string | undefined): string {
  const raw = (input ?? "skills").trim();
  if (!raw || raw === "." || raw === "/") return "";
  if (
    raw.startsWith("-") ||
    raw.startsWith("/") ||
    raw.includes("\\") ||
    raw.includes("\0") ||
    /[\r\n]/.test(raw)
  ) {
    throw new SkillLibraryError(
      "invalid_input",
      "Skills folder must be a clean relative path inside the repository.",
    );
  }
  const normalized = raw.replace(/\/+$/, "");
  const segments = normalized.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || !SAFE_SKILL_NAME.test(segment)) {
      throw new SkillLibraryError(
        "invalid_input",
        "Skills folder cannot traverse outside the repository or contain invalid segments.",
      );
    }
  }
  return segments.join("/");
}

function assertNoEmbeddedCredentials(raw: string): void {
  // Reject URLs containing `user:pass@` or `token@` (HTTPS/HTTP credentials).
  if (/^https?:\/\/[^/]*@/i.test(raw)) {
    throw new SkillLibraryError(
      "credentials_forbidden",
      "Do not paste access tokens or passwords in the repository URL. Sign in with the host CLI or SSH instead.",
    );
  }
  if (/^ssh:\/\/[^/]*:[^/]*@/i.test(raw)) {
    throw new SkillLibraryError(
      "credentials_forbidden",
      "Do not embed passwords in SSH repository URLs. Use your host SSH key instead.",
    );
  }
}

function parseStandardRepoUrl(
  value: string,
  requestedForge: PrivateSkillsRepoForge | undefined,
): ParsedRepoTarget {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new SkillLibraryError(
      "invalid_input",
      "Use owner/repo, https://host/owner/repo, or git@host:owner/repo.",
    );
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "ssh:") {
    throw new SkillLibraryError(
      "invalid_input",
      "Only HTTPS and SSH repository URLs are supported.",
    );
  }
  if (parsed.password || (parsed.protocol === "https:" && parsed.username)) {
    throw new SkillLibraryError(
      "credentials_forbidden",
      "Do not include tokens or passwords in the repository URL. Sign in with the host CLI or SSH instead.",
    );
  }
  // The same host rule as the git@host:owner/repo form: a host that git or ssh could read as an
  // option (a leading "-") or that carries anything but a name and port is refused.
  if (!SAFE_HOST.test(parsed.host)) {
    throw new SkillLibraryError("invalid_input", "The repository URL names an invalid host.");
  }
  const cleanPath = parsed.pathname.replace(/^\/+/, "").replace(/\.git$/i, "");
  if (!cleanPath || cleanPath.includes("..") || !cleanPath.includes("/")) {
    throw new SkillLibraryError(
      "invalid_input",
      "Repository URL must include an owner and repository name.",
    );
  }
  return {
    repository: cleanPath,
    remoteUrl: value,
    forge: requestedForge ?? inferForgeFromHost(parsed.hostname),
    host: parsed.host,
  };
}

export function parsePrivateRepoTarget(
  rawRepository: string,
  requestedForge: PrivateSkillsRepoForge | undefined,
  allowLocalRemotes: boolean,
): ParsedRepoTarget {
  const value = assertCleanSingleLine(rawRepository, "Repository");
  assertNoEmbeddedCredentials(value);

  if (path.isAbsolute(value) || value.startsWith("file://")) {
    if (!allowLocalRemotes) {
      throw new SkillLibraryError(
        "invalid_input",
        "Use an owner/repo name, HTTPS URL, or SSH remote URL for your private skills repository.",
      );
    }
    const localPath = value.startsWith("file://") ? new URL(value).pathname : value;
    const repoLabel = path.basename(localPath).replace(/\.git$/i, "") || "local-skills";
    return {
      repository: `local/${repoLabel}`,
      remoteUrl: localPath,
      forge: requestedForge ?? "git",
      host: "localhost",
    };
  }

  if (SAFE_OWNER_REPO.test(value)) {
    const forge = requestedForge ?? "github";
    const host = defaultHostForForge(forge);
    return {
      repository: value,
      remoteUrl: `https://${host}/${value}.git`,
      forge,
      host,
    };
  }

  const scpMatch = /^([a-zA-Z0-9._-]+)@([a-zA-Z0-9.-]+):([a-zA-Z0-9._/-]+)$/.exec(value);
  if (scpMatch) {
    const host = scpMatch[2]!;
    const rawPath = scpMatch[3]!.replace(/\.git$/i, "").replace(/^\/+/, "");
    if (!SAFE_HOST.test(host) || rawPath.includes("..") || !rawPath.includes("/")) {
      throw new SkillLibraryError("invalid_input", "Repository SSH path is invalid.");
    }
    return {
      repository: rawPath,
      remoteUrl: value,
      forge: requestedForge ?? inferForgeFromHost(host),
      host,
    };
  }

  return parseStandardRepoUrl(value, requestedForge);
}

function cliBinaryForForge(forge: PrivateSkillsRepoForge): string {
  if (forge === "github") return "gh";
  if (forge === "gitlab") return "glab";
  if (forge === "gitea") return "tea";
  return "git";
}

async function durableWriteJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await fs.open(temp, "w", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value, null, 2));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temp, file);
}

async function writeSkillFiles(directory: string, files: SkillFiles): Promise<void> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  for (const [relativePath, bytes] of files) {
    const dest = path.join(directory, relativePath);
    await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    await fs.writeFile(dest, bytes, {
      mode: files.executables?.has(relativePath) ? 0o700 : 0o600,
    });
  }
}

async function readSkillReceipt(directory: string): Promise<SkillSource | null> {
  const raw = await fs.readFile(path.join(directory, RECEIPT), "utf8").catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  if (!raw) return null;
  try {
    return SkillSourceSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function isVorteoBundledSkill(directory: string): Promise<boolean> {
  const stat = await fs
    .stat(path.join(directory, ".paseo-managed-files.json"))
    .catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
  return stat !== null;
}

async function ensureClaudeSkillLink(
  claudeSkillsDir: string,
  skillName: string,
  canonicalTarget: string,
): Promise<void> {
  await fs.mkdir(claudeSkillsDir, { recursive: true, mode: 0o700 });
  const linkPath = path.join(claudeSkillsDir, skillName);
  const existing = await fs.lstat(linkPath).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  if (existing) return;
  const target =
    process.platform === "win32"
      ? canonicalTarget
      : path.relative(claudeSkillsDir, canonicalTarget);
  await fs.symlink(target, linkPath, LINK_TYPE);
}

async function pruneClaudeSkillLink(
  claudeSkillsDir: string,
  skillName: string,
  canonicalTarget: string,
): Promise<void> {
  const linkPath = path.join(claudeSkillsDir, skillName);
  const stat = await fs.lstat(linkPath).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  if (!stat?.isSymbolicLink()) return;
  const rawTarget = await fs.readlink(linkPath);
  const resolved = path.resolve(path.dirname(linkPath), rawTarget);
  if (resolved === path.resolve(canonicalTarget)) {
    await fs.unlink(linkPath).catch((error: unknown) => {
      if (!missing(error)) throw error;
    });
  }
}

async function atomicInstallSkill(
  targetDir: string,
  files: SkillFiles,
  source: SkillSource,
  stagingRoot: string,
): Promise<void> {
  await fs.mkdir(path.dirname(targetDir), { recursive: true, mode: 0o700 });
  await fs.mkdir(stagingRoot, { recursive: true, mode: 0o700 });
  const stageDir = path.join(stagingRoot, `stage-${randomBytes(6).toString("hex")}`);
  const backupDir = path.join(stagingRoot, `backup-${randomBytes(6).toString("hex")}`);
  let movedExisting = false;
  try {
    await writeSkillFiles(stageDir, files);
    await fs.writeFile(path.join(stageDir, RECEIPT), JSON.stringify(source), { mode: 0o600 });
    const existingStat = await fs.lstat(targetDir).catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
    if (existingStat) {
      await fs.rename(targetDir, backupDir);
      movedExisting = true;
    }
    await fs.rename(stageDir, targetDir);
    if (movedExisting) {
      await fs.rm(backupDir, { recursive: true, force: true });
    }
  } catch (error) {
    if (movedExisting) {
      await fs.rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
      await fs.rename(backupDir, targetDir).catch(() => undefined);
    }
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * The skills folder inside a fresh clone, checked as it exists on disk. A repository chooses its
 * own contents, so a path that reads as a plain folder name can still be a symbolic link to
 * anywhere on the Host. Every segment must be a real folder, and the result must stay inside the
 * clone. Returns false when the folder is not there (yet), and throws when anything on the way
 * is a link, is not a folder, or resolves outside the clone.
 */
async function requireFolderInsideClone(cloneDir: string, relative: string): Promise<boolean> {
  const cloneReal = await fs.realpath(cloneDir);
  let current = cloneDir;
  for (const segment of relative.split("/").filter(Boolean)) {
    current = path.join(current, segment);
    const stat = await fs.lstat(current).catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
    if (!stat) return false;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new SkillLibraryError(
        "invalid_input",
        `"${relative}" in the repository must be a plain folder, not a symbolic link or file.`,
      );
    }
  }
  const real = await fs.realpath(current);
  if (real !== cloneReal && !real.startsWith(`${cloneReal}${path.sep}`)) {
    throw new SkillLibraryError(
      "invalid_input",
      `"${relative}" resolves outside the repository, which is not allowed.`,
    );
  }
  return true;
}

async function scanCloneSkills(input: {
  cloneDir: string;
  skillsSubpath: string;
  trackedNames: ReadonlySet<string>;
}): Promise<{ valid: ScannedRepoSkill[]; skipped: PrivateSkillsRepoConflict[] }> {
  const { cloneDir, skillsSubpath, trackedNames } = input;
  const root = skillsSubpath ? path.join(cloneDir, skillsSubpath) : cloneDir;
  if (!(await requireFolderInsideClone(cloneDir, skillsSubpath))) {
    return { valid: [], skipped: [] };
  }
  const entries = await fs.readdir(root, { withFileTypes: true }).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  if (!entries) {
    return { valid: [], skipped: [] };
  }
  const valid: ScannedRepoSkill[] = [];
  const skipped: PrivateSkillsRepoConflict[] = [];
  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) {
      skipped.push({ skillName: entry.name, reason: "Symlinked skill folders are not allowed." });
      continue;
    }
    if (!entry.isDirectory()) continue;
    if (!SAFE_SKILL_NAME.test(entry.name)) {
      skipped.push({
        skillName: entry.name,
        reason: "Folder name contains unsupported characters.",
      });
      continue;
    }
    const skillDir = path.join(root, entry.name);
    const hasSkillMd = await fs
      .stat(path.join(skillDir, "SKILL.md"))
      .then((stat) => stat.isFile())
      .catch(() => false);
    if (!hasSkillMd) {
      if (trackedNames.has(entry.name)) {
        skipped.push({ skillName: entry.name, reason: "Missing or unreadable SKILL.md." });
      }
      continue;
    }
    try {
      const pkg = await readPackage(skillDir);
      const skillMd = pkg.files.get("SKILL.md");
      if (!skillMd) throw new SkillLibraryError("metadata", "Missing SKILL.md");
      skillMetadata(skillMd);
      const directory = skillsSubpath ? `${skillsSubpath}/${entry.name}` : entry.name;
      valid.push({ name: entry.name, directory, files: pkg.files, hash: pkg.hash });
    } catch (error) {
      skipped.push({
        skillName: entry.name,
        reason: error instanceof Error ? error.message : "Failed skill validation.",
      });
    }
  }
  return { valid, skipped };
}

function buildPrCommandArgs(
  forge: PrivateSkillsRepoForge,
  params: { baseBranch: string; headBranch: string; title: string; body: string },
): { binary: string; args: string[] } | null {
  if (forge === "github") {
    return {
      binary: "gh",
      args: [
        "pr",
        "create",
        "--base",
        params.baseBranch,
        "--head",
        params.headBranch,
        "--title",
        params.title,
        "--body",
        params.body,
      ],
    };
  }
  if (forge === "gitlab") {
    return {
      binary: "glab",
      args: [
        "mr",
        "create",
        "--source-branch",
        params.headBranch,
        "--target-branch",
        params.baseBranch,
        "--title",
        params.title,
        "--description",
        params.body,
        "--yes",
      ],
    };
  }
  if (forge === "gitea") {
    return {
      binary: "tea",
      args: [
        "pulls",
        "create",
        "--base",
        params.baseBranch,
        "--head",
        params.headBranch,
        "--title",
        params.title,
        "--description",
        params.body,
      ],
    };
  }
  return null;
}

export class PrivateSkillsRepoService {
  private readonly runGit: RunGitCommand;
  private readonly resolveExecutable: (name: string) => Promise<string | null>;
  private readonly probeCliAuth: (options: { cli: string; host: string }) => Promise<boolean>;
  private readonly execCli: NonNullable<PrivateSkillsRepoDeps["execCli"]>;
  private readonly allowLocalRemotes: boolean;
  private readonly now: () => Date;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly stateDir: string,
    private readonly home = os.homedir(),
    deps: PrivateSkillsRepoDeps = {},
  ) {
    this.runGit = deps.runGit ?? runGitCommand;
    this.resolveExecutable = deps.findExecutable ?? findExecutable;
    this.probeCliAuth =
      deps.probeCliAuth ??
      ((opts) => probeHostViaCliAuthStatus({ cli: opts.cli, host: opts.host }));
    this.execCli =
      deps.execCli ??
      (async (binary, args, options) =>
        execCommand(binary, args, {
          cwd: options.cwd,
          env: await gitProcessEnv({
            cwd: options.cwd,
            env: { ...process.env, ...GIT_NON_INTERACTIVE_ENV },
          }),
          timeout: options.timeout ?? 30_000,
          maxBuffer: 2 * 1024 * 1024,
        }));
    this.allowLocalRemotes = deps.allowLocalRemotes === true;
    this.now = deps.now ?? (() => new Date());
  }

  async getStatus(): Promise<PrivateSkillsRepoStatus> {
    const stored = await this.readState();
    return this.buildStatus(stored);
  }

  connect(input: PrivateSkillsRepoConnectInput): Promise<PrivateSkillsRepoOperationResult> {
    return this.serialize(() => this.connectLocked(input));
  }

  sync(): Promise<PrivateSkillsRepoOperationResult> {
    return this.serialize(() => this.syncLocked());
  }

  proposeChange(
    input: PrivateSkillsRepoProposeChangeInput,
  ): Promise<PrivateSkillsRepoProposeChangeResult> {
    return this.serialize(() => this.proposeChangeLocked(input));
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => this.withLock(operation));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async withLock<T>(operation: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    const lockPath = path.join(this.stateDir, LOCK_FILE);
    try {
      await fs.writeFile(lockPath, String(process.pid), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      const owner = Number(await fs.readFile(lockPath, "utf8"));
      if (Number.isSafeInteger(owner) && owner > 0) {
        try {
          process.kill(owner, 0);
          throw new SkillLibraryError(
            "locked",
            "Another private skills repository sync or proposal is currently running.",
          );
        } catch (probe) {
          if (probe instanceof SkillLibraryError) throw probe;
          if (!(probe instanceof Error) || !("code" in probe) || probe.code !== "ESRCH") {
            throw probe;
          }
        }
      }
      await fs.unlink(lockPath).catch(() => undefined);
      await fs.writeFile(lockPath, String(process.pid), { flag: "wx", mode: 0o600 });
    }
    try {
      return await operation();
    } finally {
      await fs.unlink(lockPath).catch(() => undefined);
    }
  }

  private async readState(): Promise<StoredPrivateRepoState> {
    const file = path.join(this.stateDir, STATE_FILE);
    const raw = await fs.readFile(file, "utf8").catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
    if (!raw) return emptyState();
    return StoredPrivateRepoStateSchema.parse(JSON.parse(raw));
  }

  private async writeState(state: StoredPrivateRepoState): Promise<void> {
    await durableWriteJson(path.join(this.stateDir, STATE_FILE), state);
  }

  private async probeCli(
    config: PrivateSkillsRepoConfig | null,
  ): Promise<PrivateSkillsRepoCliStatus> {
    const forge: PrivateSkillsRepoForge = config?.forge ?? "github";
    const host = config?.host ?? defaultHostForForge(forge);
    const binary = cliBinaryForForge(forge);
    const resolved = await this.resolveExecutable(binary);
    if (!resolved) {
      return {
        forge,
        binary,
        installed: false,
        authenticated: false,
        detail: `${binary} is not installed on the host.`,
      };
    }
    if (forge === "git") {
      return {
        forge,
        binary,
        installed: true,
        authenticated: true,
        detail: "Uses host git SSH keys or credential helper (no token stored in Vorteo).",
      };
    }
    const authenticated = await this.probeCliAuth({ cli: binary, host });
    return {
      forge,
      binary,
      installed: true,
      authenticated,
      detail: authenticated
        ? `Signed in on host via ${binary} (${host}); no token stored in Vorteo.`
        : `Run \`${binary} auth login\` on the host to sign in to ${host}.`,
    };
  }

  private async buildStatus(stored: StoredPrivateRepoState): Promise<PrivateSkillsRepoStatus> {
    const cli = await this.probeCli(stored.config);
    const syncedSkills: PrivateSkillsRepoSyncedSkill[] = [];
    for (const item of stored.syncedSkills) {
      const pkg = await readPackage(item.targetPath).catch((error: unknown) => {
        if (missing(error)) return null;
        return null;
      });
      let state: PrivateSkillsRepoSyncedSkill["state"] = "locally_modified";
      if (pkg === null) {
        state = "missing";
      } else if (pkg.hash === item.sha256) {
        state = "in_sync";
      }
      syncedSkills.push({ ...item, state });
    }
    return {
      config: stored.config,
      cli,
      syncedSkills,
      lastSyncedAt: stored.lastSyncedAt,
      lastSyncedRevision: stored.lastSyncedRevision,
      lastError: stored.lastError,
    };
  }

  private async verifyRemoteBranch(remoteUrl: string, branch: string): Promise<void> {
    await fs.mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    const result = await this.runGit(
      ["ls-remote", "--heads", "--", remoteUrl, `refs/heads/${branch}`],
      {
        cwd: this.stateDir,
        envOverlay: GIT_NON_INTERACTIVE_ENV,
        timeout: 20_000,
      },
    ).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error);
      throw new SkillLibraryError(
        "remote_unreachable",
        `Could not reach ${remoteUrl} using the host CLI or SSH. Sign in on the host and try again. (${detail})`,
      );
    });
    const line = result.stdout.trim();
    if (!line) {
      throw new SkillLibraryError(
        "branch_missing",
        `Branch "${branch}" was not found on ${remoteUrl}.`,
      );
    }
  }

  private async connectLocked(
    input: PrivateSkillsRepoConnectInput,
  ): Promise<PrivateSkillsRepoOperationResult> {
    const existing = await this.readState();
    if (input.action === "disconnect") {
      const next: StoredPrivateRepoState = {
        version: 1,
        config: null,
        lastSyncedAt: existing.lastSyncedAt,
        lastSyncedRevision: existing.lastSyncedRevision,
        lastError: null,
        syncedSkills: [],
      };
      await this.writeState(next);
      return { status: await this.buildStatus(next), sync: null, changedSkills: false };
    }

    const target = parsePrivateRepoTarget(input.repository, input.forge, this.allowLocalRemotes);
    const branch = validateBranchName(input.branch);
    const skillsSubpath = validateSkillsSubpath(input.skillsSubpath);
    await this.verifyRemoteBranch(target.remoteUrl, branch);

    const sameRepo =
      existing.config?.repository === target.repository &&
      existing.config?.remoteUrl === target.remoteUrl;
    const nextConfig: PrivateSkillsRepoConfig = {
      repository: target.repository,
      remoteUrl: target.remoteUrl,
      forge: target.forge,
      host: target.host,
      branch,
      skillsSubpath,
      connectedAt:
        sameRepo && existing.config ? existing.config.connectedAt : this.now().toISOString(),
    };
    const nextState: StoredPrivateRepoState = {
      version: 1,
      config: nextConfig,
      lastSyncedAt: sameRepo ? existing.lastSyncedAt : null,
      lastSyncedRevision: sameRepo ? existing.lastSyncedRevision : null,
      lastError: null,
      syncedSkills: sameRepo ? existing.syncedSkills : [],
    };
    await this.writeState(nextState);

    if (input.syncNow === false) {
      return { status: await this.buildStatus(nextState), sync: null, changedSkills: false };
    }
    return this.syncLocked();
  }

  private async createTempDir(prefix: string): Promise<string> {
    const root = path.join(this.stateDir, "tmp");
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    return fs.mkdtemp(path.join(root, prefix));
  }

  private async syncLocked(): Promise<PrivateSkillsRepoOperationResult> {
    const stored = await this.readState();
    if (!stored.config) {
      throw new SkillLibraryError("not_connected", "Connect a private skills repository first.");
    }
    const config = stored.config;
    const tempRoot = await this.createTempDir("sync-");
    const cloneDir = path.join(tempRoot, "repo");
    const stagingDir = path.join(tempRoot, "staging");
    const agentsSkillsDir = path.join(this.home, ".agents", "skills");
    const claudeSkillsDir = path.join(this.home, ".claude", "skills");

    try {
      await this.runGit(
        [
          "clone",
          "--depth=1",
          "--single-branch",
          "--branch",
          config.branch,
          "--",
          config.remoteUrl,
          cloneDir,
        ],
        { cwd: tempRoot, envOverlay: GIT_NON_INTERACTIVE_ENV, timeout: 45_000 },
      );
      const revResult = await this.runGit(["rev-parse", "HEAD"], {
        cwd: cloneDir,
        envOverlay: GIT_NON_INTERACTIVE_ENV,
      });
      const revision = revResult.stdout.trim();
      if (!SHA40_RE.test(revision)) {
        throw new SkillLibraryError("sync_failed", "Could not read repository commit SHA.");
      }

      const prevByName = new Map(stored.syncedSkills.map((item) => [item.name, item]));
      const scanned = await scanCloneSkills({
        cloneDir,
        skillsSubpath: config.skillsSubpath,
        trackedNames: new Set(prevByName.keys()),
      });
      const nextTracked: StoredSyncedSkill[] = [];
      const added: string[] = [];
      const updated: string[] = [];
      const removed: string[] = [];
      const unchanged: string[] = [];
      const conflicts: PrivateSkillsRepoConflict[] = [];

      for (const incoming of scanned.valid) {
        const targetDir = path.join(agentsSkillsDir, incoming.name);
        const source: SkillSource = {
          repository: config.repository,
          revision,
          directory: incoming.directory,
        };
        const previous = prevByName.get(incoming.name);
        const outcome = await this.reconcileIncomingSkill({
          incoming,
          targetDir,
          claudeSkillsDir,
          stagingDir,
          source,
          previous,
        });
        if (outcome.kind === "conflict") {
          conflicts.push({ skillName: incoming.name, reason: outcome.reason });
          if (previous) nextTracked.push(previous);
          continue;
        }
        if (outcome.kind === "added") added.push(incoming.name);
        else if (outcome.kind === "updated") updated.push(incoming.name);
        else unchanged.push(incoming.name);
        nextTracked.push({
          name: incoming.name,
          directory: incoming.directory,
          sha256: incoming.hash,
          revision,
          targetPath: targetDir,
        });
      }

      const incomingNames = new Set(scanned.valid.map((item) => item.name));
      // A skill the repository still holds but that failed validation this time (a linked
      // folder, bad metadata) is not gone: its last good copy, its link into accounts and its
      // recorded revision stay, and the status names it as skipped. Only a skill that is truly
      // gone from the repository is removed.
      const rejectedNames = new Set(scanned.skipped.map((item) => item.skillName));
      for (const previous of stored.syncedSkills) {
        if (incomingNames.has(previous.name)) continue;
        if (rejectedNames.has(previous.name)) {
          nextTracked.push(previous);
          continue;
        }
        const removal = await this.reconcileRemovedSkill(
          previous,
          config.repository,
          claudeSkillsDir,
        );
        if (removal.kind === "conflict") {
          conflicts.push({ skillName: previous.name, reason: removal.reason });
          nextTracked.push(previous);
        } else if (removal.kind === "removed") {
          removed.push(previous.name);
        }
      }

      const syncedAt = this.now().toISOString();
      const nextState: StoredPrivateRepoState = {
        version: 1,
        config,
        lastSyncedAt: syncedAt,
        lastSyncedRevision: revision,
        lastError: null,
        syncedSkills: nextTracked.sort((a, b) => a.name.localeCompare(b.name)),
      };
      await this.writeState(nextState);

      const sync: PrivateSkillsRepoSyncSummary = {
        revision,
        added,
        updated,
        removed,
        unchanged,
        conflicts,
        skipped: scanned.skipped,
        syncedAt,
      };
      const changedSkills = added.length > 0 || updated.length > 0 || removed.length > 0;
      return { status: await this.buildStatus(nextState), sync, changedSkills };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.writeState({ ...stored, lastError: message });
      throw error;
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async reconcileIncomingSkill(params: {
    incoming: ScannedRepoSkill;
    targetDir: string;
    claudeSkillsDir: string;
    stagingDir: string;
    source: SkillSource;
    previous: StoredSyncedSkill | undefined;
  }): Promise<{ kind: "added" | "updated" | "unchanged" } | { kind: "conflict"; reason: string }> {
    const { incoming, targetDir, claudeSkillsDir, stagingDir, source, previous } = params;
    const existingStat = await fs.lstat(targetDir).catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
    if (!existingStat) {
      await atomicInstallSkill(targetDir, incoming.files, source, stagingDir);
      await ensureClaudeSkillLink(claudeSkillsDir, incoming.name, targetDir);
      return { kind: "added" };
    }
    if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) {
      return {
        kind: "conflict",
        reason: "A local symlink or file already occupies this skill name.",
      };
    }
    if (await isVorteoBundledSkill(targetDir)) {
      return {
        kind: "conflict",
        reason: "Cannot overwrite a Vorteo built-in skill.",
      };
    }
    const receipt = await readSkillReceipt(targetDir);
    const current = await readPackage(targetDir);
    const matchesThisRepo =
      receipt !== null &&
      receipt.repository === source.repository &&
      receipt.directory === source.directory;
    const unchangedAdoption = receipt === null && current.hash === incoming.hash;
    if (!matchesThisRepo && !unchangedAdoption) {
      return {
        kind: "conflict",
        reason: "A personal skill with this name already exists locally; keeping local files safe.",
      };
    }
    if (previous && current.hash !== previous.sha256 && current.hash !== incoming.hash) {
      return {
        kind: "conflict",
        reason: "Skill has unsaved local edits; open a pull request or revert before syncing.",
      };
    }
    if (current.hash === incoming.hash) {
      if (receipt === null || receipt.revision !== source.revision) {
        await fs.writeFile(path.join(targetDir, RECEIPT), JSON.stringify(source), { mode: 0o600 });
      }
      await ensureClaudeSkillLink(claudeSkillsDir, incoming.name, targetDir);
      return { kind: "unchanged" };
    }
    await atomicInstallSkill(targetDir, incoming.files, source, stagingDir);
    await ensureClaudeSkillLink(claudeSkillsDir, incoming.name, targetDir);
    return { kind: "updated" };
  }

  private async reconcileRemovedSkill(
    previous: StoredSyncedSkill,
    repository: string,
    claudeSkillsDir: string,
  ): Promise<{ kind: "removed" | "already_gone" } | { kind: "conflict"; reason: string }> {
    const stat = await fs.lstat(previous.targetPath).catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
    if (!stat) {
      await pruneClaudeSkillLink(claudeSkillsDir, previous.name, previous.targetPath);
      return { kind: "already_gone" };
    }
    if (
      stat.isSymbolicLink() ||
      !stat.isDirectory() ||
      (await isVorteoBundledSkill(previous.targetPath))
    ) {
      return { kind: "conflict", reason: "Skill ownership changed locally; skipping removal." };
    }
    const receipt = await readSkillReceipt(previous.targetPath);
    if (!receipt || receipt.repository !== repository || receipt.directory !== previous.directory) {
      return { kind: "conflict", reason: "Skill now belongs to another source; skipping removal." };
    }
    const current = await readPackage(previous.targetPath);
    if (current.hash !== previous.sha256) {
      return {
        kind: "conflict",
        reason: "Skill was deleted upstream but edited locally; keeping local copy safe.",
      };
    }
    await pruneClaudeSkillLink(claudeSkillsDir, previous.name, previous.targetPath);
    await fs.rm(previous.targetPath, { recursive: true, force: true });
    return { kind: "removed" };
  }

  private async proposeChangeLocked(
    input: PrivateSkillsRepoProposeChangeInput,
  ): Promise<PrivateSkillsRepoProposeChangeResult> {
    const stored = await this.readState();
    if (!stored.config) {
      throw new SkillLibraryError("not_connected", "Connect a private skills repository first.");
    }
    const config = stored.config;
    const skillName = assertCleanSingleLine(input.skillName, "Skill name");
    if (!SAFE_SKILL_NAME.test(skillName)) {
      throw new SkillLibraryError("invalid_input", "Skill name contains unsupported characters.");
    }
    const title = input.title.trim();
    if (!title || title.includes("\0") || /[\r\n]/.test(title)) {
      throw new SkillLibraryError("invalid_input", "Pull request title must be a single line.");
    }
    const body = (input.body ?? `Proposed update to skill \`${skillName}\` from Vorteo.`).trim();
    const headBranch = input.branchName
      ? validateBranchName(input.branchName)
      : `vorteo-skill/${skillName}-${randomBytes(3).toString("hex")}`;
    if (headBranch === config.branch) {
      throw new SkillLibraryError(
        "direct_push_forbidden",
        `Changes must be proposed on a pull-request branch, never pushed directly to "${config.branch}".`,
      );
    }

    const localSkillDir = path.join(this.home, ".agents", "skills", skillName);
    const localStat = await fs.lstat(localSkillDir).catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
    if (!localStat || !localStat.isDirectory() || localStat.isSymbolicLink()) {
      throw new SkillLibraryError("missing", `Local personal skill "${skillName}" was not found.`);
    }
    if (await isVorteoBundledSkill(localSkillDir)) {
      throw new SkillLibraryError(
        "ownership",
        "Vorteo built-in skills cannot be pushed to your private skills repository.",
      );
    }
    const pkg = await readPackage(localSkillDir);
    const skillMd = pkg.files.get("SKILL.md");
    if (!skillMd) throw new SkillLibraryError("metadata", "Skill is missing SKILL.md.");
    skillMetadata(skillMd);

    const tempRoot = await this.createTempDir("propose-");
    const cloneDir = path.join(tempRoot, "repo");
    try {
      await this.runGit(
        [
          "clone",
          "--depth=1",
          "--single-branch",
          "--branch",
          config.branch,
          "--",
          config.remoteUrl,
          cloneDir,
        ],
        { cwd: tempRoot, envOverlay: GIT_NON_INTERACTIVE_ENV, timeout: 45_000 },
      );
      await this.runGit(["checkout", "-b", headBranch], {
        cwd: cloneDir,
        envOverlay: GIT_NON_INTERACTIVE_ENV,
      });

      const repoSkillDir = config.skillsSubpath
        ? path.join(cloneDir, config.skillsSubpath, skillName)
        : path.join(cloneDir, skillName);
      // Before anything is removed or written: no link on the way may lead out of the clone.
      if (await requireFolderInsideClone(cloneDir, config.skillsSubpath)) {
        await requireFolderInsideClone(
          cloneDir,
          config.skillsSubpath ? `${config.skillsSubpath}/${skillName}` : skillName,
        );
      }
      await fs.rm(repoSkillDir, { recursive: true, force: true });
      await writeSkillFiles(repoSkillDir, pkg.files);

      const status = await this.runGit(["status", "--porcelain"], {
        cwd: cloneDir,
        envOverlay: GIT_NON_INTERACTIVE_ENV,
      });
      if (!status.stdout.trim()) {
        throw new SkillLibraryError(
          "no_changes",
          `No changes to propose — "${skillName}" already matches branch "${config.branch}".`,
        );
      }

      const repoRelativeDir = config.skillsSubpath
        ? `${config.skillsSubpath}/${skillName}`
        : skillName;
      await this.runGit(["add", "--", repoRelativeDir], {
        cwd: cloneDir,
        envOverlay: GIT_NON_INTERACTIVE_ENV,
      });

      const gitCommitEnv = await this.resolveCommitAuthorEnv(cloneDir);
      await this.runGit(["commit", "-m", title, "-m", body], {
        cwd: cloneDir,
        envOverlay: { ...GIT_NON_INTERACTIVE_ENV, ...gitCommitEnv },
      });
      const commitSha = (
        await this.runGit(["rev-parse", "HEAD"], {
          cwd: cloneDir,
          envOverlay: GIT_NON_INTERACTIVE_ENV,
        })
      ).stdout.trim();

      // Push ONLY the feature branch — never push directly to the default branch.
      await this.runGit(["push", "-u", "origin", `HEAD:refs/heads/${headBranch}`], {
        cwd: cloneDir,
        envOverlay: GIT_NON_INTERACTIVE_ENV,
        timeout: 45_000,
      });

      const prOutcome = await this.openPullRequest(config, cloneDir, {
        baseBranch: config.branch,
        headBranch,
        title,
        body,
      });
      return {
        skillName,
        baseBranch: config.branch,
        headBranch,
        commitSha,
        prUrl: prOutcome.prUrl,
        prCreated: prOutcome.prCreated,
        detail: prOutcome.detail,
      };
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async resolveCommitAuthorEnv(cloneDir: string): Promise<Record<string, string>> {
    const readConfig = async (key: string): Promise<string> => {
      const res = await this.runGit(["config", "--get", key], {
        cwd: cloneDir,
        envOverlay: GIT_NON_INTERACTIVE_ENV,
        acceptExitCodes: [0, 1],
      });
      return res.stdout.trim();
    };
    const existingName = await readConfig("user.name");
    const existingEmail = await readConfig("user.email");
    const env: Record<string, string> = {};
    if (!existingName) {
      env.GIT_AUTHOR_NAME = "Vorteo Skills";
      env.GIT_COMMITTER_NAME = "Vorteo Skills";
    }
    if (!existingEmail) {
      env.GIT_AUTHOR_EMAIL = "skills@vorteo.invalid";
      env.GIT_COMMITTER_EMAIL = "skills@vorteo.invalid";
    }
    return env;
  }

  private async openPullRequest(
    config: PrivateSkillsRepoConfig,
    cloneDir: string,
    params: { baseBranch: string; headBranch: string; title: string; body: string },
  ): Promise<{ prUrl: string | null; prCreated: boolean; detail: string | null }> {
    const command = buildPrCommandArgs(config.forge, params);
    if (!command) {
      return {
        prUrl: null,
        prCreated: false,
        detail: `Pushed branch "${params.headBranch}" without touching "${params.baseBranch}". Open a pull request on your Git host to merge.`,
      };
    }
    const binaryPath = await this.resolveExecutable(command.binary);
    if (!binaryPath) {
      return {
        prUrl: null,
        prCreated: false,
        detail: `Pushed branch "${params.headBranch}". Install and sign in with ${command.binary} on the host to open pull requests automatically.`,
      };
    }
    try {
      const { stdout, stderr } = await this.execCli(command.binary, command.args, {
        cwd: cloneDir,
        timeout: 30_000,
      });
      const urlMatch = URL_RE.exec(stdout) ?? URL_RE.exec(stderr);
      return {
        prUrl: urlMatch ? urlMatch[0] : null,
        prCreated: true,
        detail: null,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        prUrl: null,
        prCreated: false,
        detail: `Pushed branch "${params.headBranch}", but opening the pull request via ${command.binary} failed: ${detail}`,
      };
    }
  }
}

export function computeSkillFilesHash(files: SkillFiles): string {
  return packageHash(files);
}
