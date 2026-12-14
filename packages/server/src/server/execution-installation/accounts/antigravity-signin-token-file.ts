import { constants } from "node:fs";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { isTrustedCredentialsFile, replaceAtomically } from "./claude-oauth-credentials-file.js";
import {
  AntigravitySignInDeliveryError,
  type AntigravityAccessProjection,
} from "./antigravity-signin-delivery.js";
import { HostProjectionRefusal } from "./host-owned-projection.js";

/** Coordinator-owned state inside the managed account directory: receipt journal only. */
export const ANTIGRAVITY_SIGNIN_STATE_DIRECTORY = ".vorteo-signin";
const GEMINI_DIR = ".gemini";
const APP_DATA_DIR = "antigravity-cli";
const TOKEN_FILE = "antigravity-oauth-token";

/**
 * Thrown when `<accountDir>/.gemini/antigravity-cli/antigravity-oauth-token` exists or its
 * parent path cannot be trusted/read (symlink, bad permissions, torn/corrupt JSON, I/O error).
 * Distinct from returning `null` (confirmed `ENOENT` or valid tokenless `StoredToken`), so
 * `HostOwnedRefresher` treats torn in-place writes by `agy` as `storage_unreadable` instead of
 * falsely withdrawing Dev's active projection.
 */
export class AntigravityCredentialReadError extends Error {
  constructor(message = "Antigravity credential storage is unreadable.") {
    super(message);
    this.name = "AntigravityCredentialReadError";
  }
}

/**
 * What the coordinator may hold in memory from `<accountDir>/.gemini/antigravity-cli/antigravity-oauth-token`.
 * The refresh token value itself is NEVER read out or returned.
 */
export interface AntigravityHostGrant {
  accessToken: string;
  tokenType: string;
  hasRefreshToken: boolean;
  expiresAt: number | null;
  email: string | null;
  authMethod: string | null;
  projectId: string | null;
  region: string | null;
  userTier: string | null;
}

const OAuth2TokenSchema = z.object({
  access_token: z.string().optional(),
  token_type: z.string().optional(),
  refresh_token: z.string().optional(),
  expiry: z.string().optional(),
  expires_in: z.number().optional(),
});

/**
 * Matches the `codeassistclient.StoredToken` JSON format used by `agy` (`1.5.18+`).
 * Also tolerates legacy flat `oauth2.Token` files (matching `cliFileTokenStorage.LoadStoredToken`).
 */
const StoredTokenSchema = z.object({
  token: OAuth2TokenSchema.nullish(),
  auth_method: z.string().nullish(),
  id_token_email: z.string().nullish(),
  project_id: z.string().nullish(),
  region: z.string().nullish(),
  user_tier: z.string().nullish(),
  // Legacy flat fields (only used when nested `token` is absent)
  access_token: z.string().optional(),
  token_type: z.string().optional(),
  refresh_token: z.string().optional(),
  expiry: z.string().optional(),
});

function errnoCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error ? String(error.code) : undefined;
}

export function antigravityTokenDirPath(accountDir: string): string {
  return join(accountDir, GEMINI_DIR, APP_DATA_DIR);
}

export function antigravityTokenFilePath(accountDir: string): string {
  return join(accountDir, GEMINI_DIR, APP_DATA_DIR, TOKEN_FILE);
}

/** Verifies an existing directory component without following symlinks. */
async function verifyExistingDirectory(dir: string): Promise<void> {
  const named = await lstat(dir);
  if (!named.isDirectory() || (process.getuid && named.uid !== process.getuid()))
    throw new AntigravitySignInDeliveryError();
  if (process.platform === "win32") return;
  const handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    const current = await lstat(dir);
    if (
      !opened.isDirectory() ||
      opened.uid !== process.getuid!() ||
      (opened.mode & 0o022) !== 0 ||
      opened.dev !== named.dev ||
      opened.ino !== named.ino ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino
    )
      throw new AntigravitySignInDeliveryError();
  } finally {
    await handle.close();
  }
}

/**
 * Creates (if missing) and verifies a single directory component with O_NOFOLLOW, owner UID,
 * and strict 0o700 permissions. Refuses any symlink or foreign-owned directory.
 */
async function ensureOwnedPrivateDirectory(dir: string): Promise<void> {
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if (errnoCode(error) !== "EEXIST") throw new AntigravitySignInDeliveryError();
  }
  const named = await lstat(dir);
  if (!named.isDirectory() || (process.getuid && named.uid !== process.getuid()))
    throw new AntigravitySignInDeliveryError();
  if (process.platform === "win32") return;
  const handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    const current = await lstat(dir);
    if (
      !opened.isDirectory() ||
      opened.uid !== process.getuid!() ||
      (opened.mode & 0o700) !== 0o700 ||
      opened.dev !== named.dev ||
      opened.ino !== named.ino ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino
    )
      throw new AntigravitySignInDeliveryError();
    if ((opened.mode & 0o777) !== 0o700) {
      await handle.chmod(0o700);
      await handle.sync();
    }
    const after = await lstat(dir);
    const verified = await handle.stat();
    if (after.dev !== opened.dev || after.ino !== opened.ino || (verified.mode & 0o777) !== 0o700)
      throw new AntigravitySignInDeliveryError();
  } finally {
    await handle.close();
  }
}

function parseExpiryMs(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function trimNonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * Inspects a raw parsed JSON object for any local `refresh_token` and email independently of
 * `access_token` or optional schema fields, so local Dev sign-ins are never overwritten or
 * unlinked when `access_token` is empty/missing or optional fields have unexpected types.
 */
function inspectRawLocalSignIn(raw: unknown): {
  hasLocalRefreshToken: boolean;
  localEmail: string | null;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { hasLocalRefreshToken: false, localEmail: null };
  }
  const record = raw as Record<string, unknown>;
  const nested =
    record.token && typeof record.token === "object" && !Array.isArray(record.token)
      ? (record.token as Record<string, unknown>)
      : null;
  const hasLocalRefreshToken =
    trimNonEmpty(nested?.refresh_token) !== null || trimNonEmpty(record.refresh_token) !== null;
  const localEmail = trimNonEmpty(record.id_token_email);
  return { hasLocalRefreshToken, localEmail };
}

function parseGrantPayload(value: unknown): {
  valid: boolean;
  grant: AntigravityHostGrant | null;
} {
  const parsed = StoredTokenSchema.safeParse(value);
  if (!parsed.success) return { valid: false, grant: null };
  const data = parsed.data;
  const source = data.token ?? data;
  const accessToken = trimNonEmpty(source.access_token);
  if (!accessToken) return { valid: true, grant: null };
  const rawLocal = inspectRawLocalSignIn(value);
  return {
    valid: true,
    grant: {
      accessToken,
      tokenType: trimNonEmpty(source.token_type) ?? "Bearer",
      hasRefreshToken: rawLocal.hasLocalRefreshToken,
      expiresAt: parseExpiryMs(source.expiry),
      email: trimNonEmpty(data.id_token_email),
      authMethod: trimNonEmpty(data.auth_method),
      projectId: trimNonEmpty(data.project_id),
      region: trimNonEmpty(data.region),
      userTier: trimNonEmpty(data.user_tier),
    },
  };
}

interface ExistingTokenInspection {
  exists: boolean;
  corrupt: boolean;
  grant: AntigravityHostGrant | null;
  hasLocalRefreshToken: boolean;
  localEmail: string | null;
}

/**
 * Reads and inspects an existing token file without following symlinks in any component.
 * Throws `AntigravityCredentialReadError` on symlink, ownership/permission refusal, or I/O error.
 */
async function readExistingTokenJson(accountDir: string): Promise<ExistingTokenInspection> {
  const geminiDir = join(accountDir, GEMINI_DIR);
  const appDataDir = join(geminiDir, APP_DATA_DIR);
  const file = join(appDataDir, TOKEN_FILE);
  try {
    await verifyExistingDirectory(accountDir);
    await verifyExistingDirectory(geminiDir);
    await verifyExistingDirectory(appDataDir);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") {
      return {
        exists: false,
        corrupt: false,
        grant: null,
        hasLocalRefreshToken: false,
        localEmail: null,
      };
    }
    throw new AntigravityCredentialReadError();
  }
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") {
      return {
        exists: false,
        corrupt: false,
        grant: null,
        hasLocalRefreshToken: false,
        localEmail: null,
      };
    }
    throw new AntigravityCredentialReadError();
  }
  try {
    if (!isTrustedCredentialsFile(await handle.stat())) {
      throw new AntigravityCredentialReadError();
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(await handle.readFile("utf8"));
    } catch {
      return {
        exists: true,
        corrupt: true,
        grant: null,
        hasLocalRefreshToken: false,
        localEmail: null,
      };
    }
    const rawLocal = inspectRawLocalSignIn(parsed);
    const { valid, grant } = parseGrantPayload(parsed);
    return {
      exists: true,
      corrupt: !valid,
      grant,
      hasLocalRefreshToken: rawLocal.hasLocalRefreshToken,
      localEmail: grant?.email ?? rawLocal.localEmail,
    };
  } finally {
    await handle.close();
  }
}

/**
 * Reads the Host account's Antigravity grant. Verifies every directory component with
 * `O_NOFOLLOW` and checks `isTrustedCredentialsFile`. Never exposes the `refresh_token` value.
 *
 * Returns `null` ONLY on confirmed absence (`ENOENT`) or a valid tokenless `StoredToken`.
 * Throws `AntigravityCredentialReadError` on untrusted paths/permissions, I/O errors, or
 * truncated/malformed JSON so `HostOwnedRefresher` preserves Dev's projection during torn writes.
 */
export async function readAntigravityHostGrant(
  accountDir: string,
): Promise<AntigravityHostGrant | null> {
  const existing = await readExistingTokenJson(accountDir);
  if (existing.corrupt) {
    throw new AntigravityCredentialReadError("Antigravity credential file is malformed.");
  }
  return existing.grant;
}

/**
 * Safely unlinks `<accountDir>/.gemini/antigravity-cli/antigravity-oauth-token` after verifying
 * each directory component with `O_NOFOLLOW` + UID + non-group-writable checks and refusing a
 * symlinked token file. Ignores `ENOENT`.
 */
export async function removeAntigravityTokenFile(accountDir: string): Promise<void> {
  const geminiDir = join(accountDir, GEMINI_DIR);
  const appDataDir = join(geminiDir, APP_DATA_DIR);
  const file = join(appDataDir, TOKEN_FILE);
  try {
    await verifyExistingDirectory(accountDir);
    await verifyExistingDirectory(geminiDir);
    await verifyExistingDirectory(appDataDir);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return;
    throw new AntigravitySignInDeliveryError();
  }
  try {
    const st = await lstat(file);
    if (st.isSymbolicLink() || !st.isFile()) throw new AntigravitySignInDeliveryError();
    await unlink(file);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return;
    throw new AntigravitySignInDeliveryError();
  }
}

/**
 * Returns true if `accountDir` holds an installation-projected Dev credential (presence of
 * `.vorteo-signin/projection.json` in a non-symlink `.vorteo-signin` directory, or an
 * access-only token file without a `refresh_token`). Used by local removal to avoid running
 * `agy logout` against a projected Dev home.
 */
export async function isProjectedAntigravityHome(accountDir: string): Promise<boolean> {
  const stateDir = join(accountDir, ANTIGRAVITY_SIGNIN_STATE_DIRECTORY);
  const journal = join(stateDir, "projection.json");
  try {
    const dirStat = await lstat(stateDir);
    if (dirStat.isDirectory() && !dirStat.isSymbolicLink()) {
      const fileStat = await lstat(journal);
      if (fileStat.isFile() && !fileStat.isSymbolicLink()) return true;
    }
  } catch {
    // No projection journal; fall back to inspecting token file.
  }
  try {
    const grant = await readAntigravityHostGrant(accountDir);
    return grant !== null && !grant.hasRefreshToken;
  } catch {
    return false;
  }
}

/**
 * Atomically writes an access-only `StoredToken` projection to
 * `<accountDir>/.gemini/antigravity-cli/antigravity-oauth-token`, or removes it on withdrawal.
 *
 * Security invariants:
 * - Step-by-step `O_NOFOLLOW` + UID + `0o700` verification on `<accountDir>`, `.gemini`, and
 *   `.gemini/antigravity-cli`.
 * - Refuses to overwrite an existing local sign-in (any file holding a `refresh_token`, even if
 *   `access_token` is empty/missing) unless it matches the expected Google email; otherwise
 *   throws `HostProjectionRefusal("existing_sign_in")`.
 * - Withdrawals never delete an unprojected local sign-in holding a `refresh_token`.
 * - Projected JSON strictly omits `refresh_token` and writes mode `0o600` atomically.
 */
export async function writeAntigravityAccessProjection(
  accountDir: string,
  access: AntigravityAccessProjection | null,
  expectedEmail?: string | null,
): Promise<void> {
  await verifyExistingDirectory(accountDir);
  const geminiDir = join(accountDir, GEMINI_DIR);
  const appDataDir = join(geminiDir, APP_DATA_DIR);
  const file = join(appDataDir, TOKEN_FILE);

  const inspectForWrite = async (): Promise<ExistingTokenInspection> => {
    try {
      return await readExistingTokenJson(accountDir);
    } catch {
      throw new AntigravitySignInDeliveryError();
    }
  };

  if (!access) {
    const existing = await inspectForWrite();
    if (existing.corrupt && !existing.hasLocalRefreshToken) {
      throw new AntigravitySignInDeliveryError();
    }
    if (existing.exists && !existing.hasLocalRefreshToken) {
      try {
        await unlink(file);
      } catch (error) {
        if (errnoCode(error) !== "ENOENT") throw new AntigravitySignInDeliveryError();
      }
    }
    return;
  }

  await ensureOwnedPrivateDirectory(geminiDir);
  await ensureOwnedPrivateDirectory(appDataDir);
  const existing = await inspectForWrite();
  if (existing.hasLocalRefreshToken) {
    const targetEmail = trimNonEmpty(expectedEmail ?? access.email);
    const localEmail = existing.localEmail;
    if (!targetEmail || !localEmail || localEmail.toLowerCase() !== targetEmail.toLowerCase()) {
      throw new HostProjectionRefusal("existing_sign_in");
    }
  }

  // Exact `codeassistclient.StoredToken` JSON envelope expected by `agy` (NO `refresh_token`).
  const payload: Record<string, unknown> = {
    token: {
      access_token: access.accessToken,
      token_type: access.tokenType,
      expiry: new Date(access.expiresAt).toISOString(),
    },
    ...(access.authMethod ? { auth_method: access.authMethod } : {}),
    ...(access.email ? { id_token_email: access.email } : {}),
    ...(access.projectId ? { project_id: access.projectId } : {}),
    ...(access.region ? { region: access.region } : {}),
    ...(access.userTier ? { user_tier: access.userTier } : {}),
  };
  try {
    replaceAtomically(appDataDir, file, JSON.stringify(payload, null, 2));
  } catch {
    throw new AntigravitySignInDeliveryError();
  }
}
