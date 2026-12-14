import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  checkProviderLaunchAvailable,
  createProviderEnvSpec,
  resolveProviderLaunch,
} from "../../agent/provider-launch-config.js";
import { createExternalCommandProcessEnv } from "../../paseo-env.js";
import { getProviderProbeCwd } from "../../../utils/provider-probe-cwd.js";
import { execCommand, spawnProcess } from "../../../utils/spawn.js";
import type {
  ProviderLoginChallenge,
  ProviderLoginSession,
} from "../../../services/provider-login/session.js";
import type { AntigravityAccessProjection } from "./antigravity-signin-delivery.js";
import {
  readAntigravityHostGrant,
  removeAntigravityTokenFile,
  type AntigravityHostGrant,
} from "./antigravity-signin-token-file.js";
import type { HostRefreshIdentity } from "./host-owned-refresher.js";

/**
 * `agy` hardcodes `refreshingTokenSource.earlyExpiry` to 5 minutes (`300_000` ms). Invoking
 * `agy -p /usage` earlier than `expiry - 5m` is a silent no-op, so proactive Host refresh is
 * scheduled inside `< 5m` (`270_000` ms / 4m30s) to ensure `doRefresh` executes and advances
 * `expiresAt`.
 */
export const ANTIGRAVITY_REFRESH_LEAD_MS = 270_000;

const START_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 5_000;
const VERIFY_TIMEOUT_MS = 10_000;
const SIGN_OUT_TIMEOUT_MS = 15_000;
const MAX_STARTUP_OUTPUT_BYTES = 64 * 1024;
const MAX_POST_OUTPUT_CHARS = 16 * 1024;
const MAX_CODE_LENGTH = 4096;
const DISPOSE_GRACE_MS = 1_000;
const MIN_LOGIN_SUBCOMMAND_VERSION = [1, 5, 30] as const;

export const ANTIGRAVITY_START_FAILURE =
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
const UNSUPPORTED_SUBCOMMAND_PATTERN =
  /(?:unexpected argument|unknown (?:command|subcommand)|unrecognized (?:command|subcommand|option)|invalid subcommand|no such command)/i;
const AUTH_ERROR_PATTERN =
  /(?:authentication required|not (?:logged|signed) in|token expired|invalid_grant|unauthorized|unauthenticated)/i;

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_PATTERN, "");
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

function stripAcpSubcommand(args: readonly string[]): string[] {
  const copy = [...args];
  if (copy[copy.length - 1] === "acp") copy.pop();
  return copy;
}

function extractCommandErrorDetail(error: unknown): {
  code?: number | string | null;
  combined: string;
} {
  if (!(error instanceof Error)) return { combined: String(error) };
  const record = error as Error & {
    code?: number | string | null;
    stdout?: string;
    stderr?: string;
  };
  const stdout = typeof record.stdout === "string" ? record.stdout.trim() : "";
  const stderr = typeof record.stderr === "string" ? record.stderr.trim() : "";
  return {
    code: record.code,
    combined: [stderr, stdout, record.message].filter(Boolean).join("\n"),
  };
}

const POSITIVE_STATUS_VALUES = /^(?:logged_in|signed_in|authenticated|active|ok)$/i;

function extractStatusEmailFromRecord(parsed: Record<string, unknown>): string | null {
  for (const key of ["email", "id_token_email", "account", "user", "accountLabel"]) {
    const value = parsed[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function parseJsonLoginStatus(parsed: Record<string, unknown>): {
  loggedIn: boolean;
  email: string | null;
} {
  if (parsed.is_error === true || Boolean(parsed.error)) {
    return { loggedIn: false, email: null };
  }
  const email = extractStatusEmailFromRecord(parsed);
  for (const flagKey of ["loggedIn", "logged_in", "authenticated"] as const) {
    if (typeof parsed[flagKey] === "boolean") {
      return { loggedIn: parsed[flagKey], email };
    }
  }
  if (typeof parsed.status === "string") {
    return { loggedIn: POSITIVE_STATUS_VALUES.test(parsed.status.trim()), email };
  }
  return { loggedIn: false, email: null };
}

/** Parses `agy login --status` output (JSON or plain text), failing closed on unknown/error shapes. */
export function parseAntigravityLoginStatusOutput(text: string): {
  loggedIn: boolean;
  email: string | null;
} {
  const clean = stripAnsi(text).trim();
  if (!clean) return { loggedIn: false, email: null };
  if (clean.startsWith("{")) {
    try {
      const parsed = JSON.parse(clean);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parseJsonLoginStatus(parsed as Record<string, unknown>);
      }
      return { loggedIn: false, email: null };
    } catch {
      // Fall through to text patterns only if output is not valid JSON.
    }
  }
  if (AUTH_ERROR_PATTERN.test(clean) || /\bnot\s+(?:logged|signed)\s+in\b/i.test(clean)) {
    return { loggedIn: false, email: null };
  }
  const loggedInMatch = LOGGED_IN_PATTERN.exec(clean);
  if (loggedInMatch?.[1]) return { loggedIn: true, email: loggedInMatch[1] };
  const fieldMatch = FIELD_LABEL_PATTERN.exec(clean);
  if (fieldMatch?.[1]) return { loggedIn: true, email: fieldMatch[1] };
  if (/\b(?:logged|signed)\s+in\b|\bauthenticated\b/i.test(clean)) {
    return { loggedIn: true, email: EMAIL_PATTERN.exec(clean)?.[1] ?? null };
  }
  return { loggedIn: false, email: null };
}

/**
 * Parses `agy --log-file /dev/null -p /usage --output-format json` stdout for pre-1.5.30
 * live backend verification. Rejects authentication errors and empty/malformed output.
 */
export function isAntigravityUsageVerified(stdout: string, stderr = ""): boolean {
  const combined = stripAnsi(`${stdout}\n${stderr}`).trim();
  if (!combined || AUTH_ERROR_PATTERN.test(combined)) return false;
  const clean = stripAnsi(stdout).trim();
  if (!clean) return false;
  try {
    const parsed = JSON.parse(clean) as Record<string, unknown>;
    if (parsed.is_error === true || parsed.error) return false;
    const status = typeof parsed.status === "string" ? parsed.status.toUpperCase() : null;
    if (status === "SUCCESS" || status === "NO_QUOTA") return true;
    if (Array.isArray(parsed.buckets) || Array.isArray(parsed.models) || parsed.quota !== undefined)
      return true;
    return typeof parsed.result === "string" && !AUTH_ERROR_PATTERN.test(parsed.result);
  } catch {
    return false;
  }
}

/** Access-only projection for Dev. Null when the grant cannot be projected usefully. */
export function antigravityAccessProjection(
  grant: AntigravityHostGrant | null,
): AntigravityAccessProjection | null {
  if (!grant || grant.expiresAt === null) return null;
  return {
    accessToken: grant.accessToken,
    tokenType: grant.tokenType,
    expiresAt: grant.expiresAt,
    email: grant.email,
    ...(grant.authMethod ? { authMethod: grant.authMethod } : {}),
    ...(grant.projectId ? { projectId: grant.projectId } : {}),
    ...(grant.region ? { region: grant.region } : {}),
    ...(grant.userTier ? { userTier: grant.userTier } : {}),
  };
}

/**
 * Whether the Host should proactively refresh this grant now.
 * Strictly inside `agy`'s hardcoded 5-minute `earlyExpiry` window (`ANTIGRAVITY_REFRESH_LEAD_MS`).
 */
export function needsAntigravityHostRefresh(
  grant: AntigravityHostGrant | null,
  now: number,
): boolean {
  return Boolean(
    grant?.hasRefreshToken &&
    grant.expiresAt !== null &&
    grant.expiresAt - now <= ANTIGRAVITY_REFRESH_LEAD_MS,
  );
}

/** Isolated account environment matching `plugins/antigravity-provider/server/accounts.ts`. */
export function antigravityAccountEnvironment(accountDir: string) {
  const heavyQueueDir =
    process.env.VORTEO_HEAVY_QUEUE_DIR ||
    path.resolve(homedir(), ".local", "share", "vorteo-host", "state", "heavy-jobs");
  return createProviderEnvSpec({
    runtimeSettings: {
      env: {
        HOME: accountDir,
        VORTEO_HEAVY_QUEUE_DIR: heavyQueueDir,
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        SSH_CONNECTION: "1 2 3 4",
        GEMINI_API_KEY: "",
        AGY_ADC_AUTH: "",
        GOOGLE_GEMINI_BASE_URL: "",
      },
    },
  });
}

/** Executes a command with stdin closed immediately so headless `agy` never blocks waiting for TTY input. */
export function execWithoutInput(
  command: string,
  args: string[],
  options: NonNullable<Parameters<typeof execCommand>[2]> & { signal?: AbortSignal } = {},
): Promise<{ stdout: string; stderr: string }> {
  const env = createExternalCommandProcessEnv(
    command,
    options.env ?? options.baseEnv ?? process.env,
    ...(options.envOverlay ? [options.envOverlay] : []),
  );
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env,
        encoding: "utf8",
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        signal: options.signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stdout, stderr }));
        else resolve({ stdout, stderr });
      },
    );
    child.stdin?.end();
  });
}

export async function resolveHostAntigravityLaunch(): Promise<{
  executable: string;
  args: string[];
}> {
  const launch = await resolveProviderLaunch({
    defaultBinary: "agy",
    includeFallbackDirs: true,
  });
  const available = await checkProviderLaunchAvailable(launch);
  if (!available.resolvedPath)
    throw new Error("Antigravity CLI (agy) is unavailable on this host.");
  return { executable: available.resolvedPath, args: stripAcpSubcommand(launch.args) };
}

export interface AntigravityVerifyOptions {
  run?: typeof execWithoutInput;
  resolveLaunch?: () => Promise<{ executable: string; args: string[] }>;
  timeoutMs?: number;
}

/**
 * Verifies an isolated Antigravity account home on Dev (or Host).
 * - On `agy >= 1.5.30`: runs `agy login --status` (`10s` timeout, `32KB` maxBuffer).
 * - On pre-`1.5.30` (`1.5.18`–`1.5.29` where `agy login` does not exist): cleanly falls back to
 *   `agy --log-file /dev/null -p /usage --output-format json` + `id_token_email` from the token file.
 * - Requires case-insensitive email match whenever both `expectedEmail` and observed email are non-null.
 */
function matchesExpectedEmail(expectedEmail: string | null, email: string | null): boolean {
  return !expectedEmail || !email || email.toLowerCase() === expectedEmail.toLowerCase();
}

async function verifyAntigravityViaUsageFallback(input: {
  run: typeof execWithoutInput;
  launch: { executable: string; args: string[] };
  envSpec: ReturnType<typeof antigravityAccountEnvironment>;
  cwd: string;
  timeout: number;
  grantEmail: string | null;
  expectedEmail: string | null;
}): Promise<{ verified: boolean; email: string | null }> {
  try {
    const { stdout, stderr } = await input.run(
      input.launch.executable,
      [...input.launch.args, "--log-file", "/dev/null", "-p", "/usage", "--output-format", "json"],
      {
        ...input.envSpec,
        cwd: input.cwd,
        timeout: input.timeout,
        maxBuffer: 64 * 1024,
      },
    );
    if (!isAntigravityUsageVerified(stdout, stderr)) return { verified: false, email: null };
    return {
      verified: matchesExpectedEmail(input.expectedEmail, input.grantEmail),
      email: input.grantEmail,
    };
  } catch {
    return { verified: false, email: null };
  }
}

export async function verifyAntigravityAccount(
  accountDir: string,
  expectedEmail: string | null,
  options: AntigravityVerifyOptions = {},
): Promise<{ verified: boolean; email: string | null }> {
  const run = options.run ?? execWithoutInput;
  const resolveLaunch = options.resolveLaunch ?? resolveHostAntigravityLaunch;
  const timeout = options.timeoutMs ?? VERIFY_TIMEOUT_MS;
  const grant = await readAntigravityHostGrant(accountDir).catch(() => null);
  let launch: { executable: string; args: string[] };
  try {
    launch = await resolveLaunch();
  } catch {
    return { verified: false, email: null };
  }
  const cwd = await getProviderProbeCwd();
  const envSpec = antigravityAccountEnvironment(accountDir);

  try {
    const { stdout, stderr } = await run(launch.executable, [...launch.args, "login", "--status"], {
      ...envSpec,
      cwd,
      timeout,
      maxBuffer: 32 * 1024,
    });
    const parsed = parseAntigravityLoginStatusOutput(`${stdout}\n${stderr}`);
    if (!parsed.loggedIn) return { verified: false, email: parsed.email };
    const email = parsed.email ?? grant?.email ?? null;
    return { verified: matchesExpectedEmail(expectedEmail, email), email };
  } catch (error) {
    const detail = extractCommandErrorDetail(error);
    const unsupported =
      UNSUPPORTED_SUBCOMMAND_PATTERN.test(detail.combined) ||
      (detail.code === 2 && /\blogin\b/i.test(detail.combined));
    if (!unsupported) {
      return { verified: false, email: null };
    }
  }

  // Pre-1.5.30 fallback using `/usage` live backend verification plus `id_token_email`.
  return verifyAntigravityViaUsageFallback({
    run,
    launch,
    envSpec,
    cwd,
    timeout,
    grantEmail: grant?.email ?? null,
    expectedEmail,
  });
}

class AntigravityHostLoginSession implements ProviderLoginSession {
  readonly scope: string;
  private process: ChildProcessWithoutNullStreams | null = null;
  private closed: Promise<void> = Promise.resolve();
  private readonly probeAbort = new AbortController();
  private started = false;
  private stopping = false;
  private submitted = false;
  private challengeReady = false;
  private accountLabel: string | null = null;

  constructor(
    private readonly executable: string,
    private readonly baseArgs: readonly string[],
    private readonly accountDir: string,
    private readonly run: typeof execWithoutInput,
    private readonly spawn: typeof spawnProcess,
    private readonly startupTimeoutMs = START_TIMEOUT_MS,
  ) {
    this.scope = path.resolve(accountDir);
  }

  private async supportsLoginSubcommand(): Promise<boolean> {
    const envSpec = antigravityAccountEnvironment(this.accountDir);
    const cwd = await getProviderProbeCwd();
    try {
      const { stdout } = await this.run(this.executable, [...this.baseArgs, "--help"], {
        ...envSpec,
        cwd,
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        signal: this.probeAbort.signal,
      });
      const clean = stripAnsi(stdout);
      if (/^\s*login\b/m.test(clean)) return true;
      if (/^\s*acp\b/m.test(clean) || /Available subcommands:/i.test(clean)) return false;
    } catch {
      if (this.probeAbort.signal.aborted) return false;
    }
    try {
      const { stdout } = await this.run(this.executable, [...this.baseArgs, "--version"], {
        ...envSpec,
        cwd,
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: 8192,
        signal: this.probeAbort.signal,
      });
      const version = parseSemverTriplet(stdout);
      return version !== null && isVersionAtLeast(version, MIN_LOGIN_SUBCOMMAND_VERSION);
    } catch {
      return false;
    }
  }

  async start(onComplete: (succeeded: boolean) => void): Promise<ProviderLoginChallenge> {
    if (this.stopping || this.started) throw new Error("Sign-in is no longer available.");
    this.started = true;
    await mkdir(this.accountDir, { recursive: true, mode: 0o700 });
    if (this.stopping) throw new Error("Sign-in was cancelled.");

    const supportsLogin = await this.supportsLoginSubcommand();
    if (this.stopping) throw new Error("Sign-in was cancelled.");

    const subcommandArgs = supportsLogin ? ["login", "--no-browser"] : ["acp", "--login"];
    const child = this.spawn(this.executable, [...this.baseArgs, ...subcommandArgs], {
      ...antigravityAccountEnvironment(this.accountDir),
      cwd: await getProviderProbeCwd(),
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    this.process = child;
    this.closed = new Promise((resolve) => child.once("close", () => resolve()));

    return new Promise<ProviderLoginChallenge>((resolve, reject) => {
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
        reject(new Error(ANTIGRAVITY_START_FAILURE));
      };

      const startupTimeout = setTimeout(() => {
        fail();
        void this.dispose();
      }, this.startupTimeoutMs);
      startupTimeout.unref();

      const onData = (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        postOutput = (postOutput + text).slice(-MAX_POST_OUTPUT_CHARS);
        const matchLabel = LOGGED_IN_PATTERN.exec(stripAnsi(postOutput));
        if (matchLabel?.[1]) this.accountLabel = matchLabel[1];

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
        finishComplete(code === 0);
      });
    });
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
    return (
      this.accountLabel ??
      (await readAntigravityHostGrant(this.accountDir).catch(() => null))?.email ??
      null
    );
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

interface HostCliOptions {
  run?: typeof execWithoutInput;
  spawn?: typeof spawnProcess;
  resolveLaunch?: () => Promise<{ executable: string; args: string[] }>;
  startupTimeoutMs?: number;
}

export function createAntigravityHostCli(options: HostCliOptions = {}) {
  const run = options.run ?? execWithoutInput;
  const spawn = options.spawn ?? spawnProcess;
  const resolveLaunch = options.resolveLaunch ?? resolveHostAntigravityLaunch;

  return {
    async loginSession(accountDir: string): Promise<ProviderLoginSession> {
      const launch = await resolveLaunch();
      return new AntigravityHostLoginSession(
        launch.executable,
        launch.args,
        accountDir,
        run,
        spawn,
        options.startupTimeoutMs,
      );
    },
    /**
     * `agy --log-file /dev/null -p /usage --output-format json` executes OAuth2 refresh and
     * persists the updated token JSON when `now >= expiry - 5m` (zero LLM tokens).
     * Success is judged by re-reading `antigravity-oauth-token`.
     */
    async refresh(accountDir: string, timeoutMs: number): Promise<void> {
      const launch = await resolveLaunch();
      await run(
        launch.executable,
        [...launch.args, "--log-file", "/dev/null", "-p", "/usage", "--output-format", "json"],
        {
          ...antigravityAccountEnvironment(accountDir),
          cwd: await getProviderProbeCwd(),
          timeout: Math.max(1_000, timeoutMs),
          maxBuffer: 128 * 1024,
        },
      );
    },
    async logout(accountDir: string): Promise<void> {
      const launch = await resolveLaunch();
      try {
        await run(launch.executable, [...launch.args, "logout"], {
          ...antigravityAccountEnvironment(accountDir),
          cwd: await getProviderProbeCwd(),
          timeout: SIGN_OUT_TIMEOUT_MS,
          maxBuffer: 64 * 1024,
        });
      } catch (error) {
        const detail = extractCommandErrorDetail(error);
        const unsupported =
          UNSUPPORTED_SUBCOMMAND_PATTERN.test(detail.combined) ||
          (detail.code === 2 && /\blogout\b/i.test(detail.combined));
        if (!unsupported) throw error;
      }
      // Always ensure the Host token file is removed safely via O_NOFOLLOW verification.
      await removeAntigravityTokenFile(accountDir);
    },
    async identity(accountDir: string): Promise<HostRefreshIdentity | null> {
      const grant = await readAntigravityHostGrant(accountDir).catch(() => null);
      if (grant?.email) return { email: grant.email, orgId: null };
      const verified = await verifyAntigravityAccount(accountDir, null, {
        run,
        resolveLaunch,
        timeoutMs: VERIFY_TIMEOUT_MS,
      });
      return verified.email ? { email: verified.email, orgId: null } : null;
    },
    async verify(
      accountDir: string,
      expectedEmail: string | null,
    ): Promise<{ verified: boolean; email: string | null }> {
      return verifyAntigravityAccount(accountDir, expectedEmail, {
        run,
        resolveLaunch,
        timeoutMs: VERIFY_TIMEOUT_MS,
      });
    },
  };
}
export type AntigravityHostCli = ReturnType<typeof createAntigravityHostCli>;
