import type { ProviderRemovalPlan } from "@getpaseo/protocol/provider-removal";
import type { ProviderAccountSupport, ProviderLaunch } from "@getpaseo/plugin/server/provider";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync, rmSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import {
  isValidGenericAccountBase,
  ProviderOverrideSchema,
  type ProviderRuntimeSettings,
} from "@getpaseo/protocol/provider-config";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import {
  checkProviderLaunchAvailable,
  createProviderEnv,
  createProviderEnvSpec,
  resolveProviderLaunch,
} from "../../server/agent/provider-launch-config.js";
import { claudeSignInMode } from "../../server/agent/providers/claude/sign-in-mode.js";
import { execCommand } from "../../utils/spawn.js";
import { claudeKeychainServiceForConfigDir } from "../quota-fetcher/providers/claude.js";

export class ProviderRemovalError extends Error {}

/**
 * A full sign-in Claude account keeps its OAuth grant in CLI storage derived from its config
 * directory; on macOS that Keychain item survives deleting the directory. Run the account's own
 * CLI logout before deletion. Returns a warning instead of throwing: sign-out failure must not
 * block removal. Nothing runs unless the reviewed plan is still current and the home is managed.
 */
export async function signOutClaudeFullSignIn(
  input: RemovalInput,
  expectedRevision: string,
): Promise<string | null> {
  const configured = input.providers[input.providerId];
  if (!configured) return null;
  const provider = ProviderOverrideSchema.parse(configured);
  if (provider.extends !== "claude" || claudeSignInMode(provider.env) !== "full") return null;
  // Without its own directory, logout would act on whatever CLAUDE_CONFIG_DIR the daemon
  // inherited, which can be another managed account when it was started from an agent shell.
  const configDir = provider.env?.CLAUDE_CONFIG_DIR;
  if (!configDir) return null;
  const plan = planProviderRemoval(input);
  if (plan.revision !== expectedRevision || plan.credentials !== "managed") return null;
  const failure =
    process.platform === "darwin"
      ? `Claude sign-out did not finish for ${plan.name}. Its saved sign-in may remain in the Keychain item “${claudeKeychainServiceForConfigDir(configDir)}”.`
      : `Claude sign-out did not finish for ${plan.name}.`;
  // Same override conversion as the provider registry: a configured argv replaces the binary.
  const runtimeSettings: ProviderRuntimeSettings = {
    command: provider.command ? { mode: "replace", argv: provider.command } : undefined,
    env: provider.env,
  };
  try {
    const launch = await resolveProviderLaunch({
      commandConfig: runtimeSettings.command,
      defaultBinary: "claude",
      env: createProviderEnv({ runtimeSettings }),
      includeFallbackDirs: runtimeSettings.env?.PATH === undefined,
    });
    const available = await checkProviderLaunchAvailable(launch);
    if (!available.resolvedPath) return failure;
    await execCommand(available.resolvedPath, [...launch.args, "auth", "logout"], {
      ...createProviderEnvSpec({ runtimeSettings }),
      timeout: 15_000,
      maxBuffer: 64 * 1024,
    });
    return null;
  } catch {
    return failure;
  }
}

const GENERIC_SIGN_OUT_TIMEOUT_MS = 15_000;
const ACCOUNT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Guards against running `agy logout` inside a legacy Dev home holding an access-only
 * token projected by an earlier build, which could otherwise revoke the Home Host's grant.
 */
async function hasProjectedAntigravityToken(accountDir: string): Promise<boolean> {
  const stateDir = path.join(accountDir, ".vorteo-signin");
  const journal = path.join(stateDir, "projection.json");
  try {
    const dirStat = await lstat(stateDir);
    if (dirStat.isDirectory() && !dirStat.isSymbolicLink()) {
      const fileStat = await lstat(journal);
      if (fileStat.isFile() && !fileStat.isSymbolicLink()) return true;
    }
  } catch {
    // No projection journal; inspect the token file directly.
  }
  const tokenPath = path.join(accountDir, ".gemini", "antigravity-cli", "antigravity-oauth-token");
  try {
    const tokenStat = await lstat(tokenPath);
    if (!tokenStat.isFile() || tokenStat.isSymbolicLink()) return false;
    const raw: unknown = JSON.parse(await readFile(tokenPath, "utf8"));
    if (!raw || typeof raw !== "object") return false;
    const record = raw as Record<string, unknown>;
    const token =
      record.token && typeof record.token === "object"
        ? (record.token as Record<string, unknown>)
        : record;
    const access = typeof token.access_token === "string" ? token.access_token.trim() : "";
    const refresh = typeof token.refresh_token === "string" ? token.refresh_token.trim() : "";
    return access.length > 0 && refresh.length === 0;
  } catch {
    return false;
  }
}

/**
 * Invokes plugin-provided account sign-out with a 15-second timeout and converts any failure
 * into a non-blocking warning string so removal can still proceed.
 */
export async function signOutGenericAccount(input: {
  accountSupport?: ProviderAccountSupport;
  launch?: ProviderLaunch;
  accountDir: string;
}): Promise<string | undefined> {
  const signOut = input.accountSupport?.signOut;
  if (!signOut) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const signOutPromise = (async () => {
      if (await hasProjectedAntigravityToken(input.accountDir)) return undefined;
      return signOut({
        launch: input.launch as ProviderLaunch,
        accountDir: input.accountDir,
      });
    })();
    // Avoid unhandled rejection if the 15s timeout wins the race.
    void signOutPromise.catch(() => {});
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Sign-out timed out."));
      }, GENERIC_SIGN_OUT_TIMEOUT_MS);
      (timer as { unref?: () => void }).unref?.();
    });
    const result = await Promise.race([signOutPromise, timeoutPromise]);
    return result?.warning || undefined;
  } catch (error) {
    const detail = error instanceof Error && error.message ? `: ${error.message}` : ".";
    return `Account sign-out did not finish${detail}`;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface RemovalInput {
  paseoHome: string;
  providers: MutableDaemonConfig["providers"];
  providerId: string;
  defaultCodexHome: string;
  defaultClaudeHome: string;
}

export function defaultProviderAccountHomes() {
  return {
    defaultCodexHome: process.env.CODEX_HOME ?? path.join(homedir(), ".codex"),
    defaultClaudeHome: process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"),
  };
}

/** Legacy config removal must not orphan managed files, including batched removals. */
export function assertProviderConfigRemoval(
  input: Omit<RemovalInput, "providerId"> & { removeProviders: string[] },
): void {
  for (const providerId of input.removeProviders) {
    const provider = input.providers[providerId];
    if (!provider) continue;
    const parsed = ProviderOverrideSchema.parse(provider);
    if (!parsed.extends || parsed.extends === "acp") continue;
    const removal = {
      ...input,
      providerId,
      providers: Object.fromEntries(
        Object.entries(input.providers).filter(
          ([id]) => id === providerId || !input.removeProviders.includes(id),
        ),
      ),
    };
    const plan = planProviderRemoval(removal);
    const home = accountHome(removal);
    if (plan.credentials === "managed" && home && existsSync(home)) {
      throw new ProviderRemovalError(
        "Use connection deletion to remove this account and its saved credentials.",
      );
    }
  }
}

// Resolve existing ancestors too: an absent child under a symlink still belongs
// to the symlink target, not to the apparent managed directory.
function canonicalPath(location: string): string {
  const absolute = path.resolve(location);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = path.dirname(absolute);
  if (parent === absolute) return absolute;
  return path.join(canonicalPath(parent), path.basename(absolute));
}

function overlaps(left: string, right: string): boolean {
  return left === right || left.startsWith(right + path.sep) || right.startsWith(left + path.sep);
}

function isGenericAccountProvider(
  providerId: string,
  extendsId: string | undefined,
): extendsId is string {
  if (!extendsId || !isValidGenericAccountBase(extendsId)) return false;
  const prefix = `${extendsId}-account-`;
  return providerId.startsWith(prefix) && ACCOUNT_UUID.test(providerId.slice(prefix.length));
}

function configuredHomes(env: Record<string, string> | undefined): string[] {
  return Object.entries(env ?? {})
    .filter(([key, value]) => /(^HOME$|_HOME$|_CONFIG_DIR$)/.test(key) && path.isAbsolute(value))
    .map(([, value]) => value);
}

function accountHome(input: RemovalInput): string | null {
  const configured = input.providers[input.providerId];
  if (!configured)
    throw new ProviderRemovalError("This provider was already removed. Refresh the provider list.");
  const provider = ProviderOverrideSchema.parse(configured);
  if (BUILTIN_PROVIDER_IDS.includes(input.providerId))
    throw new ProviderRemovalError("Built-in providers can be disabled, but cannot be deleted.");
  if (provider.extends === "claude")
    return provider.env?.CLAUDE_CONFIG_DIR ?? input.defaultClaudeHome;
  if (provider.extends === "codex") return provider.env?.CODEX_HOME ?? input.defaultCodexHome;
  if (isGenericAccountProvider(input.providerId, provider.extends)) {
    const managedPath = path.join(
      input.paseoHome,
      `${provider.extends}-accounts`,
      input.providerId,
    );
    const homes = configuredHomes(provider.env);
    if (homes.length === 0) return managedPath;
    const managedHome = canonicalPath(managedPath);
    return homes.find((home) => canonicalPath(home) === managedHome) ?? homes[0];
  }
  return null;
}

interface HomeInspectionResult {
  credentials: "managed" | "external";
  sharedWith: string[];
  sharedProviderIds: string[];
}

function inspectBuiltinFamilyHome(
  input: RemovalInput,
  resolvedCanonicalHome: string,
  baseProvider: "claude" | "codex",
): HomeInspectionResult {
  const homeVariable = baseProvider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
  const defaultHome = baseProvider === "claude" ? input.defaultClaudeHome : input.defaultCodexHome;
  const root = path.join(canonicalPath(input.paseoHome), `${baseProvider}-accounts`);
  const inManagedRoot = path.dirname(resolvedCanonicalHome) === root;
  const isAccountDirectory = new RegExp(
    `^${baseProvider}-account-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`,
  ).test(path.basename(resolvedCanonicalHome));
  const credentials: "managed" | "external" =
    inManagedRoot && isAccountDirectory ? "managed" : "external";
  const sharedWith: string[] = [];
  const sharedProviderIds: string[] = [];
  for (const [id, configured] of Object.entries(input.providers)) {
    if (id === input.providerId) continue;
    const candidate = ProviderOverrideSchema.parse(configured);
    const candidateHome = candidate.env?.[homeVariable];
    const usesDefault = id === baseProvider || candidate.extends === baseProvider;
    const otherHome = candidateHome ?? (usesDefault ? defaultHome : null);
    if (otherHome && overlaps(resolvedCanonicalHome, canonicalPath(otherHome))) {
      sharedWith.push(candidate.label ?? id);
      sharedProviderIds.push(id);
    }
  }
  // Built-ins may be absent from the override map while still using the host's CLI home.
  if (
    !input.providers[baseProvider] &&
    overlaps(resolvedCanonicalHome, canonicalPath(defaultHome))
  ) {
    sharedWith.push({ claude: "Claude", codex: "Codex" }[baseProvider]);
    sharedProviderIds.push(baseProvider);
  }
  return { credentials, sharedWith, sharedProviderIds };
}

function inspectGenericFamilyHome(
  input: RemovalInput,
  resolvedCanonicalHome: string,
  baseProvider: string,
): HomeInspectionResult {
  const root = path.join(canonicalPath(input.paseoHome), `${baseProvider}-accounts`);
  const inManagedRoot = path.dirname(resolvedCanonicalHome) === root;
  const isAccountDirectory =
    path.basename(resolvedCanonicalHome) === input.providerId &&
    isGenericAccountProvider(input.providerId, baseProvider);
  const credentials: "managed" | "external" =
    inManagedRoot && isAccountDirectory ? "managed" : "external";
  const sharedWith: string[] = [];
  const sharedProviderIds: string[] = [];
  for (const [id, configured] of Object.entries(input.providers)) {
    if (id === input.providerId) continue;
    const candidate = ProviderOverrideSchema.parse(configured);
    const candidatePaths = configuredHomes(candidate.env);
    const sameFamily = id === baseProvider || candidate.extends === baseProvider;
    if (
      candidatePaths.length === 0 &&
      isGenericAccountProvider(id, candidate.extends) &&
      candidate.extends === baseProvider
    ) {
      candidatePaths.push(path.join(input.paseoHome, `${baseProvider}-accounts`, id));
    }
    if (
      candidatePaths.some((otherHome) => {
        const canonicalOther = canonicalPath(otherHome);
        return sameFamily
          ? overlaps(resolvedCanonicalHome, canonicalOther)
          : canonicalOther === resolvedCanonicalHome ||
              canonicalOther.startsWith(resolvedCanonicalHome + path.sep);
      })
    ) {
      sharedWith.push(candidate.label ?? id);
      sharedProviderIds.push(id);
    }
  }
  return { credentials, sharedWith, sharedProviderIds };
}

export function planProviderRemoval(input: RemovalInput): ProviderRemovalPlan {
  const home = accountHome(input);
  const provider = ProviderOverrideSchema.parse(input.providers[input.providerId]);
  const isBuiltinFamily = provider.extends === "claude" || provider.extends === "codex";
  const name = provider.label ?? input.providerId;
  let sharedWith: string[] = [];
  let sharedProviderIds: string[] = [];
  let credentials: ProviderRemovalPlan["credentials"] = "external";
  let canonicalHome: string | null = null;
  if (home) {
    const resolvedCanonicalHome = canonicalPath(home);
    canonicalHome = resolvedCanonicalHome;
    if (isBuiltinFamily) {
      const baseProvider = provider.extends === "claude" ? "claude" : "codex";
      ({ credentials, sharedWith, sharedProviderIds } = inspectBuiltinFamilyHome(
        input,
        resolvedCanonicalHome,
        baseProvider,
      ));
    } else if (provider.extends) {
      ({ credentials, sharedWith, sharedProviderIds } = inspectGenericFamilyHome(
        input,
        resolvedCanonicalHome,
        provider.extends,
      ));
    }
    if (sharedWith.length > 0) credentials = "shared";
  }
  // A policy projection can disable the connection after confirmation. Runtime
  // credentials and ownership must still match the reviewed deletion target.
  const revision = createHash("sha256")
    .update(
      JSON.stringify({
        providerId: input.providerId,
        providerType: provider.extends,
        accountId: provider.installationAccountId,
        runtime: {
          command: provider.command,
          env: provider.env,
          options: provider.options,
          params: provider.params,
          removed: provider.removed,
        },
        name,
        canonicalHome,
        credentials,
        sharedWith,
        sharedProviderIds,
      }),
    )
    .digest("hex");
  return {
    providerId: input.providerId,
    name,
    credentials,
    sharedWith,
    revision,
  };
}

/** Call only after provider processes and sign-in have stopped, then remove config.
 * A cleanup failure leaves the connection present so the user can retry. */
export function deleteManagedProviderCredentials(
  input: RemovalInput,
  expectedRevision: string,
): ProviderRemovalPlan {
  const plan = planProviderRemoval(input);
  if (plan.revision !== expectedRevision)
    throw new ProviderRemovalError("Provider settings changed. Review deletion again.");
  if (plan.credentials !== "managed") return plan;
  const home = accountHome(input);
  if (!home) throw new ProviderRemovalError("The account directory is unavailable.");
  // Refuse a final-component symlink even when it points back inside the managed root.
  // Otherwise unlinking it would leave the actual credential directory behind.
  if (existsSync(home) && lstatSync(home).isSymbolicLink())
    throw new ProviderRemovalError(
      "The account directory is a symbolic link. Remove its credentials manually.",
    );
  rmSync(home, { recursive: true, force: true });
  return plan;
}
