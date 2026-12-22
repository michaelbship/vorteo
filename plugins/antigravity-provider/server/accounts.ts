import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { statSync } from "node:fs";
import {
  lstat,
  mkdir,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  unlink,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { bootstrapIsolatedHome, execCommand, spawnProcess } from "@getpaseo/plugin/server";
import type {
  ProviderAccountLoginChallenge,
  ProviderAccountLoginSession,
  ProviderAccountSupport,
  ProviderLaunch,
} from "@getpaseo/plugin/server/provider";
import { stripAcpSubcommand } from "./usage.js";

const START_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 5_000;
const SIGN_OUT_TIMEOUT_MS = 15_000;
const MAX_STARTUP_OUTPUT_BYTES = 64 * 1024;
const MAX_POST_OUTPUT_CHARS = 16 * 1024;
const MAX_CODE_LENGTH = 4096;
const DISPOSE_GRACE_MS = 1000;
const MIN_LOGIN_SUBCOMMAND_VERSION = [1, 5, 30] as const;

const START_FAILURE_MESSAGE =
  "Could not start Antigravity sign-in. Check that the Antigravity CLI (agy) is installed on the Host, then try again.";

// Matches ANSI OSC, CSI, and single-character ESC sequences without literal control-char regexes.
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const CSI_C1 = String.fromCharCode(0x9b);
const ANSI_ESCAPE_PATTERN = new RegExp(
  `(?:${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|[${ESC}${CSI_C1}]\\[[0-?]*[ -/]*[@-~]|${ESC}[@-Z\\\\-_])`,
  "g",
);
const OAUTH_URL_PATTERN = /https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?[^\s]+(?=\s)/;
const LOGGED_IN_PATTERN = /(?:Logged|Signed)\s+in\s+as\s+([^\s(]+?)\.?(?=\s|$)/i;
const FIELD_LABEL_PATTERN = /(?:Account|Email|User)\s*:\s*([^\s(]+?)\.?(?=\s|$)/i;
const EMAIL_PATTERN = /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/;
const UNSUPPORTED_LOGOUT_PATTERN =
  /(?:unexpected argument|unknown (?:command|subcommand)|unrecognized (?:command|subcommand|option)|invalid subcommand|no such command)/i;

const PREPARED_CACHE_LIMIT = 256;
const preparedHomeByDir = new Map<string, Awaited<ReturnType<typeof bootstrapIsolatedHome>>>();

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_PATTERN, "");
}

function tokenFilePath(accountDir: string): string {
  return path.join(accountDir, ".gemini", "antigravity-cli", "antigravity-oauth-token");
}

async function fileExists(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isFile();
  } catch {
    return false;
  }
}

async function directoryExists(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

function hasFileSync(target: string): boolean {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}

function accountHeavyQueueDir(accountDir: string, override?: string): string {
  return (
    override ||
    process.env.VORTEO_HEAVY_QUEUE_DIR ||
    preparedHomeByDir.get(path.resolve(accountDir))?.heavyQueueDir ||
    path.resolve(homedir(), ".local", "share", "vorteo-host", "state", "heavy-jobs")
  );
}

const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

async function realpathOrNull(target: string): Promise<string | null> {
  try {
    return await realpath(target);
  } catch {
    return null;
  }
}

async function listSkillDirs(directory: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch {
    return [];
  }
  const names: string[] = [];
  for (const name of entries) {
    if (await fileExists(path.join(directory, name, "SKILL.md"))) names.push(name);
  }
  return names;
}

/**
 * Ensures an isolated Antigravity account home sees every skill in `<realHome>/.agents/skills`.
 * Accounts whose `.agents` is already symlinked to `<realHome>/.agents` (the default from
 * `bootstrapIsolatedHome`) need no extra work; accounts with a real `.agents` folder receive
 * per-skill symlinks without touching account-owned skills and have stale links pruned.
 */
export async function ensureAntigravityAccountSkills(
  accountDir: string,
  realHome: string = homedir(),
): Promise<void> {
  const resolvedAccount = await realpathOrNull(accountDir);
  const resolvedRealHome = await realpathOrNull(realHome);
  if (!resolvedAccount || (resolvedRealHome && resolvedAccount === resolvedRealHome)) return;

  const daemonAgents = path.join(realHome, ".agents");
  const daemonSkills = path.join(daemonAgents, "skills");
  const accountAgents = path.join(resolvedAccount, ".agents");
  const accountAgentsInfo = await lstat(accountAgents).catch(() => null);
  if (accountAgentsInfo === null) {
    if (await directoryExists(daemonAgents)) {
      await symlink(daemonAgents, accountAgents, LINK_TYPE).catch(() => {});
      return;
    }
    return;
  }
  if (accountAgentsInfo.isSymbolicLink() || !accountAgentsInfo.isDirectory()) return;

  const accountSkills = path.join(accountAgents, "skills");
  await mkdir(accountSkills, { recursive: true }).catch(() => {});
  const accountSkillsInfo = await lstat(accountSkills).catch(() => null);
  if (!accountSkillsInfo?.isDirectory()) return;

  for (const name of await listSkillDirs(daemonSkills)) {
    await symlink(path.join(daemonSkills, name), path.join(accountSkills, name), LINK_TYPE).catch(
      () => {},
    );
  }
  const existing = await readdir(accountSkills, { withFileTypes: true }).catch(() => []);
  for (const entry of existing) {
    if (!entry.isSymbolicLink()) continue;
    const linkPath = path.join(accountSkills, entry.name);
    const rawTarget = await readlink(linkPath).catch(() => null);
    if (
      !rawTarget ||
      path.resolve(path.dirname(linkPath), rawTarget) !== path.join(daemonSkills, entry.name)
    )
      continue;
    if (!(await directoryExists(linkPath))) {
      await unlink(linkPath).catch(() => {});
    }
  }
}

export function withIsolatedAccountQueue(launch: ProviderLaunch): ProviderLaunch {
  const { HOME: home, VORTEO_HEAVY_QUEUE_DIR: override } = launch.env;
  if (!home || override || path.resolve(home) === path.resolve(homedir())) return launch;
  return {
    ...launch,
    env: { ...launch.env, VORTEO_HEAVY_QUEUE_DIR: accountHeavyQueueDir(home) },
  };
}

function buildAccountEnv(accountDir: string, heavyQueueOverride?: string): Record<string, string> {
  const prepared = preparedHomeByDir.get(path.resolve(accountDir));
  const realHome = homedir();
  const realGitConfig = path.join(realHome, ".gitconfig");
  const env: Record<string, string> = {
    HOME: accountDir,
    VORTEO_HEAVY_QUEUE_DIR: accountHeavyQueueDir(accountDir, heavyQueueOverride),
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    SSH_CONNECTION: "1 2 3 4",
    GEMINI_API_KEY: "",
    AGY_ADC_AUTH: "",
    GOOGLE_GEMINI_BASE_URL: "",
  };
  if (prepared?.gitConfigGlobal) {
    env.GIT_CONFIG_GLOBAL = prepared.gitConfigGlobal;
  } else if (!prepared && hasFileSync(realGitConfig)) {
    env.GIT_CONFIG_GLOBAL = realGitConfig;
  }
  return env;
}

function buildLaunchEnv(
  baseEnv: Readonly<Record<string, string>>,
  accountDir: string,
): Record<string, string> {
  if (path.resolve(accountDir) === path.resolve(homedir())) return { ...baseEnv };
  return {
    ...baseEnv,
    ...buildAccountEnv(accountDir, baseEnv.VORTEO_HEAVY_QUEUE_DIR),
    SSH_CONNECTION: baseEnv.SSH_CONNECTION || "1 2 3 4",
  };
}

function isVersionAtLeast(
  actual: readonly [number, number, number],
  minimum: readonly [number, number, number],
): boolean {
  for (let index = 0; index < 3; index += 1) {
    if (actual[index]! !== minimum[index]!) return actual[index]! > minimum[index]!;
  }
  return true;
}

function parseSemverTriplet(text: string): readonly [number, number, number] | null {
  const match = /\b(\d+)\.(\d+)\.(\d+)\b/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function extractLiveAccountLabel(text: string): string | null {
  const match = LOGGED_IN_PATTERN.exec(text);
  return match?.[1] ?? null;
}

const AUTH_ERROR_PATTERN =
  /(?:authentication required|not (?:logged|signed) in|token expired|invalid_grant|unauthorized|unauthenticated)/i;
const POSITIVE_STATUS_VALUES = /^(?:logged_in|signed_in|authenticated|active|ok)$/i;

function extractStatusLabelFromJson(parsed: Record<string, unknown>): {
  loggedIn: boolean;
  label: string | null;
} {
  if (parsed.is_error === true || Boolean(parsed.error)) {
    return { loggedIn: false, label: null };
  }
  let label: string | null = null;
  for (const key of ["email", "id_token_email", "account", "user", "accountLabel"]) {
    const value = parsed[key];
    if (typeof value === "string" && value.trim()) {
      label = value.trim();
      break;
    }
  }
  for (const flagKey of ["loggedIn", "logged_in", "authenticated"] as const) {
    if (typeof parsed[flagKey] === "boolean") {
      return { loggedIn: parsed[flagKey], label };
    }
  }
  if (typeof parsed.status === "string") {
    return { loggedIn: POSITIVE_STATUS_VALUES.test(parsed.status.trim()), label };
  }
  return { loggedIn: false, label: null };
}

function extractStatusAccountLabel(text: string): { loggedIn: boolean; label: string | null } {
  const clean = stripAnsi(text).trim();
  if (!clean) return { loggedIn: false, label: null };
  if (clean.startsWith("{")) {
    try {
      const parsed = JSON.parse(clean);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return extractStatusLabelFromJson(parsed as Record<string, unknown>);
      }
      return { loggedIn: false, label: null };
    } catch {
      // Fall through to text patterns if output is not valid JSON.
    }
  }
  if (AUTH_ERROR_PATTERN.test(clean) || /\bnot\s+(?:logged|signed)\s+in\b/i.test(clean)) {
    return { loggedIn: false, label: null };
  }
  const loggedInMatch = LOGGED_IN_PATTERN.exec(clean);
  if (loggedInMatch?.[1]) return { loggedIn: true, label: loggedInMatch[1] };
  const fieldMatch = FIELD_LABEL_PATTERN.exec(clean);
  if (fieldMatch?.[1]) return { loggedIn: true, label: fieldMatch[1] };
  if (/\b(?:logged|signed)\s+in\b|\bauthenticated\b/i.test(clean)) {
    return { loggedIn: true, label: EMAIL_PATTERN.exec(clean)?.[1] ?? null };
  }
  return { loggedIn: false, label: null };
}

async function probeSupportsLoginSubcommand(
  launch: ProviderLaunch,
  env: Record<string, string>,
  cwd: string,
  signal: AbortSignal,
): Promise<boolean> {
  const prefix = stripAcpSubcommand(launch.args);
  try {
    const { stdout } = await execCommand(launch.command, [...prefix, "--help"], {
      env,
      cwd,
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      signal,
    });
    const clean = stripAnsi(stdout);
    if (/^\s*login\b/m.test(clean)) return true;
    if (/^\s*acp\b/m.test(clean) || /Available subcommands:/i.test(clean)) return false;
  } catch {
    if (signal.aborted) return false;
  }
  try {
    const { stdout } = await execCommand(launch.command, [...prefix, "--version"], {
      env,
      cwd,
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 8192,
      signal,
    });
    const version = parseSemverTriplet(stdout);
    return version !== null && isVersionAtLeast(version, MIN_LOGIN_SUBCOMMAND_VERSION);
  } catch {
    return false;
  }
}

async function probeLoginStatus(
  launch: ProviderLaunch,
  env: Record<string, string>,
  accountDir: string,
): Promise<{ loggedIn: boolean; label: string | null }> {
  const prefix = stripAcpSubcommand(launch.args);
  try {
    const { stdout, stderr } = await execCommand(launch.command, [...prefix, "login", "--status"], {
      env,
      cwd: accountDir,
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 32 * 1024,
    });
    return extractStatusAccountLabel(`${stdout}\n${stderr}`);
  } catch (error) {
    const detail = extractCommandErrorDetail(error);
    if (UNSUPPORTED_LOGOUT_PATTERN.test(detail.combined)) {
      return { loggedIn: await fileExists(tokenFilePath(accountDir)), label: null };
    }
    return { loggedIn: false, label: null };
  }
}

function extractCommandErrorDetail(error: unknown): {
  code?: number | string | null;
  combined: string;
  message: string;
} {
  if (!(error instanceof Error)) {
    return { combined: String(error), message: String(error) };
  }
  const record = error as Error & {
    code?: number | string | null;
    stdout?: string;
    stderr?: string;
  };
  const stdout = typeof record.stdout === "string" ? record.stdout.trim() : "";
  const stderr = typeof record.stderr === "string" ? record.stderr.trim() : "";
  const combined = [stderr, stdout, record.message].filter(Boolean).join("\n");
  return {
    code: record.code,
    combined,
    message: stderr || stdout || record.message,
  };
}

class AntigravityLoginSession implements ProviderAccountLoginSession {
  readonly scope: string;
  private readonly launch: ProviderLaunch;
  private readonly accountDir: string;
  private readonly startupTimeoutMs: number;
  private process: ChildProcessWithoutNullStreams | null = null;
  private closed: Promise<void> = Promise.resolve();
  private readonly probeAbort = new AbortController();
  private started = false;
  private stopping = false;
  private submitted = false;
  private challengeReady = false;
  private accountLabel: string | null = null;
  private readonly env: Record<string, string>;

  constructor(launch: ProviderLaunch, accountDir: string, startupTimeoutMs: number) {
    this.launch = launch;
    this.accountDir = accountDir;
    this.startupTimeoutMs = startupTimeoutMs;
    this.scope = path.resolve(accountDir);
    this.env = buildLaunchEnv(launch.env, accountDir);
  }

  async start(onComplete: (succeeded: boolean) => void): Promise<ProviderAccountLoginChallenge> {
    if (this.stopping || this.started) throw new Error("Sign-in is no longer available.");
    this.started = true;
    await mkdir(this.accountDir, { recursive: true, mode: 0o700 });
    if (this.stopping) throw new Error("Sign-in was cancelled.");

    const supportsLoginSubcommand = await probeSupportsLoginSubcommand(
      this.launch,
      this.env,
      this.accountDir,
      this.probeAbort.signal,
    );
    if (this.stopping) throw new Error("Sign-in was cancelled.");

    const prefix = stripAcpSubcommand(this.launch.args);
    const subcommandArgs = supportsLoginSubcommand ? ["login", "--no-browser"] : ["acp", "--login"];
    const child = spawnProcess(this.launch.command, [...prefix, ...subcommandArgs], {
      env: this.env,
      cwd: this.accountDir,
      stdio: "pipe",
    });
    this.process = child;
    this.closed = new Promise((resolve) => child.once("close", () => resolve()));

    return new Promise<ProviderAccountLoginChallenge>((resolve, reject) => {
      let startupOutput = "";
      let postOutput = "";
      let settledStartup = false;
      let completed = false;

      const finishComplete = (succeeded: boolean) => {
        if (completed || this.stopping) return;
        completed = true;
        onComplete(succeeded);
      };

      const fail = () => {
        if (settledStartup) return;
        settledStartup = true;
        clearTimeout(startupTimeout);
        reject(new Error(START_FAILURE_MESSAGE));
      };

      const startupTimeout = setTimeout(() => {
        fail();
        void this.dispose();
      }, this.startupTimeoutMs);
      startupTimeout.unref();

      const onData = (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        postOutput = (postOutput + text).slice(-MAX_POST_OUTPUT_CHARS);
        const label = extractLiveAccountLabel(stripAnsi(postOutput));
        if (label) this.accountLabel = label;

        if (this.challengeReady || this.stopping) return;
        startupOutput += text;
        if (startupOutput.length > MAX_STARTUP_OUTPUT_BYTES) {
          fail();
          void this.dispose();
          return;
        }
        const match = OAUTH_URL_PATTERN.exec(stripAnsi(startupOutput));
        if (!match) return;
        let url: URL;
        try {
          url = new URL(match[0]);
        } catch {
          fail();
          void this.dispose();
          return;
        }
        this.challengeReady = true;
        startupOutput = "";
        settledStartup = true;
        clearTimeout(startupTimeout);
        resolve({ verificationUrl: url.href, userCode: "", inputRequired: true });
      };

      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.stdin.on("error", () => {});

      child.once("error", () => {
        clearTimeout(startupTimeout);
        fail();
        if (this.challengeReady) finishComplete(false);
      });

      child.once("close", (code) => {
        clearTimeout(startupTimeout);
        if (!this.challengeReady) {
          fail();
          return;
        }
        if (this.stopping) return;
        if (code !== 0) {
          finishComplete(false);
          return;
        }
        void this.verifyCompletion(supportsLoginSubcommand).then(
          (verified) => finishComplete(verified),
          () => finishComplete(false),
        );
      });
    });
  }

  private async verifyCompletion(supportsLoginSubcommand: boolean): Promise<boolean> {
    const tokenExists = await fileExists(tokenFilePath(this.accountDir));
    if (supportsLoginSubcommand) {
      if (!this.accountLabel || !tokenExists) {
        const status = await probeLoginStatus(this.launch, this.env, this.accountDir);
        if (status.label && !this.accountLabel) {
          this.accountLabel = status.label;
        }
        return status.loggedIn;
      }
      return true;
    }
    return tokenExists;
  }

  async submitCode(code: string): Promise<void> {
    const trimmed = code.trim();
    if (!trimmed || trimmed.length > MAX_CODE_LENGTH || !/^[!-~]+$/.test(trimmed)) {
      throw new Error(
        "Paste the complete sign-in code or callback URL without spaces or line breaks.",
      );
    }
    const child = this.process;
    if (
      !this.challengeReady ||
      this.stopping ||
      this.submitted ||
      !child?.stdin ||
      child.exitCode !== null
    ) {
      throw new Error("This sign-in attempt is no longer accepting a code. Refresh its status.");
    }
    const stdin = child.stdin;
    this.submitted = true;
    await new Promise<void>((resolve, reject) => {
      stdin.write(`${trimmed}\n`, (error) => {
        if (error) reject(new Error("Could not submit the sign-in code. Start sign-in again."));
        else resolve();
      });
    });
  }

  async readAccountLabel(): Promise<string | null> {
    return this.accountLabel;
  }

  cancel(): Promise<void> {
    return this.dispose();
  }

  async dispose(): Promise<void> {
    this.stopping = true;
    this.probeAbort.abort();
    const child = this.process;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
    const force = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Process already exited.
        }
      }
    }, DISPOSE_GRACE_MS);
    force.unref();
    await this.closed;
    clearTimeout(force);
  }
}

export interface AntigravityAccountSupportOptions {
  startupTimeoutMs?: number;
}

export function createAntigravityAccountSupport(
  options?: AntigravityAccountSupportOptions,
): ProviderAccountSupport {
  const startupTimeoutMs = options?.startupTimeoutMs ?? START_TIMEOUT_MS;
  return {
    loginMode: "oauth-code",
    signInButtonLabel: "Open Antigravity sign-in",
    codeInputPrompt: "Paste the authorization code or callback URL from Google",
    startFailureMessage: START_FAILURE_MESSAGE,
    buildEnv({ accountDir }) {
      return buildAccountEnv(accountDir);
    },
    validateEnv(env, { accountDir }) {
      if (!env.HOME) return false;
      const sameHome =
        env.HOME === accountDir || path.resolve(env.HOME) === path.resolve(accountDir);
      return (
        sameHome && (env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === "1" || Boolean(env.SSH_CONNECTION))
      );
    },
    async prepareDirectory({ accountDir, realHome }) {
      const prepared = await bootstrapIsolatedHome({ accountDir, realHome });
      await ensureAntigravityAccountSkills(accountDir, realHome).catch(() => {});
      if (preparedHomeByDir.size >= PREPARED_CACHE_LIMIT) {
        preparedHomeByDir.clear();
      }
      preparedHomeByDir.set(path.resolve(accountDir), prepared);
    },
    async openLoginSession({ launch, accountDir }) {
      return new AntigravityLoginSession(launch, accountDir, startupTimeoutMs);
    },
    async signOut({ launch, accountDir }) {
      const prefix = stripAcpSubcommand(launch.args);
      const env = buildLaunchEnv(launch.env, accountDir);
      const cwd = (await directoryExists(accountDir)) ? accountDir : tmpdir();
      try {
        await execCommand(launch.command, [...prefix, "logout"], {
          env,
          cwd,
          timeout: SIGN_OUT_TIMEOUT_MS,
          maxBuffer: 64 * 1024,
        });
        return {};
      } catch (error) {
        const detail = extractCommandErrorDetail(error);
        const unsupported =
          UNSUPPORTED_LOGOUT_PATTERN.test(detail.combined) ||
          (detail.code === 2 && /\blogout\b/i.test(detail.combined));
        if (unsupported) {
          try {
            await rm(tokenFilePath(accountDir), { force: true });
            return {};
          } catch (rmError) {
            return { warning: extractCommandErrorDetail(rmError).message };
          }
        }
        return {
          warning: detail.message || "Could not sign out of Antigravity cleanly.",
        };
      }
    },
  };
}
