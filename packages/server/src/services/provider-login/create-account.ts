import path from "node:path";
import { homedir } from "node:os";
import type {
  GatewayAccountCreateInput,
  GatewayAccountCreated,
} from "@getpaseo/protocol/provider-login";
import {
  ProviderGatewaySchema,
  isValidGenericAccountBase,
} from "@getpaseo/protocol/provider-config";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { ProviderAccountSupport } from "@getpaseo/plugin/server/provider";
import { z } from "zod";
import type { DaemonConfigStore } from "../../server/daemon-config-store.js";
import {
  claudeManagedAccountEnvironment,
  claudeSignInEnvironment,
  claudeSignInMode,
  type ClaudeSignInMode,
} from "../../server/agent/providers/claude/sign-in-mode.js";
import { markClaudeAccountFullSignIn } from "../../server/agent/providers/claude/setup-token-runtime.js";
import { CLAUDE_GATEWAY_PINNED_ENVIRONMENT } from "../../server/agent/providers/claude/gateway-auth.js";
import { gatewayAddressAllowed } from "../../server/gateway/gateway-address.js";
import { normalizeGatewayAddress } from "../../server/gateway/gateway-client.js";
import { gatewayAccountsDirectory } from "../../server/gateway/gateway-entry.js";

export class AccountCreationError extends Error {}

const AccountEnvironmentSchema = z.record(z.string(), z.string());

interface AccountCreationInput {
  paseoHome: string;
  store: Pick<DaemonConfigStore, "get" | "createProviderAccountBinding">;
  creationId: string;
  name: string;
}

interface ClaudeAccountCreationInput extends AccountCreationInput {
  /** Fixed at creation. A retry must request the same type as the original. */
  signIn?: ClaudeSignInMode;
}

export function createCodexAccount(input: AccountCreationInput) {
  return createAccount(input, "codex", "CODEX_HOME");
}

export function createClaudeAccount(input: ClaudeAccountCreationInput) {
  return oneAtATime(input, () =>
    createAccount(input, "claude", "CLAUDE_CONFIG_DIR", input.signIn ?? "setup-token"),
  );
}

/**
 * Creating and upgrading one Claude binding run one at a time, so each sees what the one before
 * it did and only the request that really writes the binding reports a change.
 */
const bindingWrites = new Map<string, Promise<unknown>>();

async function oneAtATime<T>(
  input: Pick<AccountCreationInput, "paseoHome" | "creationId">,
  write: () => Promise<T>,
): Promise<T> {
  const key = `${input.paseoHome}\u0000${input.creationId}`;
  const earlier = bindingWrites.get(key);
  // A failed write does not hold up the next one.
  const run = (earlier ? earlier.catch(() => undefined) : Promise.resolve()).then(write);
  bindingWrites.set(key, run);
  try {
    return await run;
  } finally {
    if (bindingWrites.get(key) === run) bindingWrites.delete(key);
  }
}

/** Additional subscription accounts must not use credentials inherited from the daemon. */
function claudeAccountEnvironment(home: string, signIn: ClaudeSignInMode): Record<string, string> {
  return {
    CLAUDE_CONFIG_DIR: home,
    ...claudeManagedAccountEnvironment(),
    ...claudeSignInEnvironment(signIn),
  };
}

interface ClaudeAccountUpgradeInput extends AccountCreationInput {
  store: Pick<
    DaemonConfigStore,
    | "get"
    | "createProviderAccountBinding"
    | "replaceProviderEnv"
    | "readInstallationSettingsAuthority"
  >;
}

export interface ClaudeAccountUpgradeResult {
  providerId: string;
  name: string;
  changed: boolean;
}

/**
 * Switches a managed setup-token binding to full sign-in in place: same provider ID, same
 * CLAUDE_CONFIG_DIR and history, other env entries kept. It runs only after the installation
 * definition records `signIn: "full"`, which the coordinator writes after a verified sign-in, so
 * no client can drop a working setup token without one. A missing binding is created as full.
 *
 * `changed` is false when the binding already uses full sign-in. The installation repeats this
 * request on every reconcile pass, so callers act only on a real switch.
 */
export async function upgradeClaudeAccount(
  input: ClaudeAccountUpgradeInput,
): Promise<ClaudeAccountUpgradeResult> {
  const creationId = z.string().uuid().parse(input.creationId);
  return oneAtATime(input, () => upgradeBinding(input, creationId));
}

async function upgradeBinding(
  input: ClaudeAccountUpgradeInput,
  creationId: string,
): Promise<ClaudeAccountUpgradeResult> {
  const providerId = `claude-account-${creationId}`;
  const home = path.join(input.paseoHome, "claude-accounts", providerId);
  if (!input.store.get().providers[providerId]) {
    const created = await createAccount(input, "claude", "CLAUDE_CONFIG_DIR", "full");
    return { ...created, changed: true };
  }
  const settled = readClaudeBinding(input, providerId, home);
  if (claudeSignInMode(settled.env) === "full")
    return { providerId, name: settled.label, changed: false };
  const admission = await input.store.readInstallationSettingsAuthority();
  const definition = admission?.settings.providerDefinitions?.find(
    (item) => item.bindings[admission.serverId] === providerId,
  );
  if (
    definition?.accountSetup?.provider !== "claude" ||
    definition.accountSetup.creationId !== creationId ||
    definition.accountSetup.signIn !== "full"
  )
    throw new AccountCreationError(
      "Upgrade this account through the installation's Claude sign-in controls.",
    );
  // Another writer may have changed the binding while the authority was read (a delivered or
  // withdrawn key, or the switch itself). From here to the write nothing waits, so the decision
  // and the env that is written both come from the binding as it is now.
  const current = readClaudeBinding(input, providerId, home);
  const result = { providerId, name: current.label };
  if (claudeSignInMode(current.env) === "full") return { ...result, changed: false };
  // Written first so a retry after a failed env write still reaches running sessions, which move
  // from the setup token to the full sign-in on their next turn.
  markClaudeAccountFullSignIn(home);
  input.store.replaceProviderEnv(providerId, {
    ...current.env,
    ...claudeAccountEnvironment(home, "full"),
  });
  return { ...result, changed: true };
}

/** The binding as stored now, or the reason it cannot be upgraded. */
function readClaudeBinding(
  input: ClaudeAccountUpgradeInput,
  providerId: string,
  home: string,
): { label: string; env: Record<string, string> } {
  const existing = input.store.get().providers[providerId];
  if (!existing || existing.removed)
    throw new AccountCreationError(
      "This local connection was removed. Restore it in Settings before signing in.",
    );
  const env = AccountEnvironmentSchema.safeParse(existing.env);
  if (existing.extends !== "claude" || !env.success || env.data.CLAUDE_CONFIG_DIR !== home)
    throw new AccountCreationError("This account identifier is already in use.");
  if (typeof existing.label !== "string")
    throw new AccountCreationError("The account configuration has no name.");
  return { label: existing.label, env: env.data };
}

/** How soon a catalogue that failed after the switch is tried again from a repeated request. */
const CATALOG_RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
/** The installation repeats the request every few seconds; an account it stops asking about is forgotten. */
const CATALOG_RETRY_IDLE_MS = 2 * 60_000;
const failedCatalogRetries = new Map<
  string,
  { attempts: number; retryAt: number; seenAt: number }
>();

export interface ClaudeUpgradeEffects {
  clearUsage(providerId: string): void;
  refreshCatalog(providerId: string): void;
  /** Whether the account's catalogue last settled as a failure. */
  catalogFailed(providerId: string): boolean;
  now?: () => number;
}

/**
 * What a daemon does once an upgrade request has succeeded. A real switch clears the usage list
 * and refreshes the account's catalogue, which then read the full sign-in. A repeat does neither:
 * clearing on each one would leave the usage list empty for every account. The one exception is
 * a catalogue that failed, which nothing else would check again; the repeats retry it after 1,
 * 5, then every 15 minutes.
 */
export function applyClaudeUpgradeEffects(
  account: { providerId: string; changed: boolean },
  effects: ClaudeUpgradeEffects,
): void {
  const { providerId } = account;
  if (account.changed) {
    failedCatalogRetries.delete(providerId);
    effects.clearUsage(providerId);
    effects.refreshCatalog(providerId);
    return;
  }
  if (!effects.catalogFailed(providerId)) {
    failedCatalogRetries.delete(providerId);
    return;
  }
  const now = effects.now?.() ?? Date.now();
  // Accounts that were removed or excluded get no more repeats, so their entries only go here.
  for (const [id, entry] of failedCatalogRetries) {
    if (now - entry.seenAt > CATALOG_RETRY_IDLE_MS) failedCatalogRetries.delete(id);
  }
  const known = failedCatalogRetries.get(providerId);
  if (known && now < known.retryAt) {
    known.seenAt = now;
    return;
  }
  const attempts = known ? known.attempts + 1 : 0;
  const delay = CATALOG_RETRY_MS[Math.min(attempts, CATALOG_RETRY_MS.length - 1)] ?? 15 * 60_000;
  failedCatalogRetries.set(providerId, { attempts, retryAt: now + delay, seenAt: now });
  // The first repeat only starts the clock: the refresh that just failed is not repeated at once.
  if (known) effects.refreshCatalog(providerId);
}

/** A retry uses the same provider ID and home, including after a lost response or restart. */
async function createAccount(
  input: AccountCreationInput,
  provider: "codex" | "claude",
  homeVariable: "CODEX_HOME" | "CLAUDE_CONFIG_DIR",
  claudeSignIn: ClaudeSignInMode = "setup-token",
): Promise<{ providerId: string; name: string }> {
  const creationId = z.string().uuid().parse(input.creationId);
  const name = input.name.trim();
  if (!name || name.length > 100)
    throw new AccountCreationError("Enter an account name of 1 to 100 characters.");
  const providerId = `${provider}-account-${creationId}`;
  const home = path.join(input.paseoHome, `${provider}-accounts`, providerId);
  const existing = input.store.get().providers[providerId];
  if (existing) {
    if (existing.removed)
      throw new AccountCreationError(
        "This local connection was removed. Restore it in Settings before signing in.",
      );
    const env = AccountEnvironmentSchema.safeParse(existing.env);
    if (
      existing.extends !== provider ||
      !env.success ||
      env.data[homeVariable] !== home ||
      (provider === "claude" && claudeSignInMode(env.data) !== claudeSignIn)
    ) {
      throw new AccountCreationError("This account identifier is already in use.");
    }
    if (typeof existing.label !== "string")
      throw new AccountCreationError("The account configuration has no name.");
    return { providerId, name: existing.label };
  }
  const env =
    provider === "claude" ? claudeAccountEnvironment(home, claudeSignIn) : { [homeVariable]: home };
  // The login session creates the directory. Never copy another account's credentials.
  const saved = await input.store.createProviderAccountBinding(providerId, {
    extends: provider,
    label: name,
    enabled: true,
    env,
  });
  const label = saved.providers[providerId].label;
  return { providerId, name: typeof label === "string" ? label : name };
}

interface GatewayAccountCreationInput
  extends GatewayAccountCreateInput, Pick<AccountCreationInput, "paseoHome" | "store"> {}

/** Create the binding without a key. Its isolated Claude folder is initialized at launch. */
export async function createGatewayAccount(
  input: GatewayAccountCreationInput,
): Promise<GatewayAccountCreated> {
  const creationId = z.string().uuid().parse(input.creationId);
  const name = input.name.trim();
  if (!name || name.length > 100)
    throw new AccountCreationError("Enter an account name of 1 to 100 characters.");
  const address = normalizeGatewayAddress(input.address);
  if (!address)
    throw new AccountCreationError(
      "Enter the gateway's address, starting with https:// or http://.",
    );
  const plainHttp = input.plainHttp === true;
  if (!gatewayAddressAllowed(address, plainHttp))
    throw new AccountCreationError(
      "This address is plain http on another machine. Allow that for this account first.",
    );

  const providerId = `gateway-account-${creationId}`;
  const home = path.join(gatewayAccountsDirectory(input.paseoHome), providerId);
  const env = {
    ...CLAUDE_GATEWAY_PINNED_ENVIRONMENT,
    CLAUDE_CONFIG_DIR: home,
    ANTHROPIC_BASE_URL: address,
  };
  const saved = await input.store.createProviderAccountBinding(
    providerId,
    { extends: "claude", label: name, enabled: true, gateway: plainHttp ? { plainHttp } : {}, env },
    (existing) => {
      if (existing.removed)
        throw new AccountCreationError(
          "This local connection was removed. Restore it in Settings before adding it again.",
        );
      const gateway = ProviderGatewaySchema.safeParse(existing.gateway);
      const environment = AccountEnvironmentSchema.safeParse(existing.env);
      // COMPAT(providerGateway): a daemon from before gateway accounts drops the mark, and the
      // restored mark cannot carry the plain http approval. Plain http to another machine is
      // only ever saved with that approval, so the coordinator's request may restore it.
      const lostApproval =
        plainHttp &&
        gateway.success &&
        gateway.data.plainHttp !== true &&
        !gatewayAddressAllowed(address, false);
      const matchesGateway =
        existing.extends === "claude" &&
        gateway.success &&
        ((gateway.data.plainHttp === true) === plainHttp || lostApproval);
      const matchesEnvironment =
        environment.success &&
        Object.entries(env).every(([key, value]) => environment.data[key] === value);
      if (!matchesGateway || !matchesEnvironment)
        throw new AccountCreationError("This account identifier is already in use.");
      if (lostApproval) return { ...existing, gateway: { ...gateway.data, plainHttp: true } };
    },
  );
  const label = saved.providers[providerId].label;
  return { providerId, name: typeof label === "string" ? label : providerId };
}

export interface GenericAccountCreationInput extends AccountCreationInput {
  baseProviderId: string;
  options?: Readonly<Record<string, JsonValue>>;
  accountSupport: ProviderAccountSupport;
}

type ExistingGenericProviderEntry = Readonly<{
  removed?: boolean;
  extends?: string;
  env?: unknown;
  label?: string;
}>;

function matchesExpectedAccountEnv(
  env: Readonly<Record<string, string>>,
  expectedEnv: Readonly<Record<string, string>>,
  accountDir: string,
): boolean {
  const expectedEntries = Object.entries(expectedEnv);
  if (expectedEntries.length > 0) {
    return expectedEntries.every(([key, value]) => env[key] === value);
  }
  return Object.values(env).includes(accountDir) || Object.keys(env).length === 0;
}

/** Create a plugin-managed account binding with an isolated folder and validated options/env. */
export async function createGenericAccount(
  input: GenericAccountCreationInput,
): Promise<{ providerId: string; name: string }> {
  const creationId = z.string().uuid().parse(input.creationId);
  const name = input.name.trim();
  if (!name || name.length > 100) {
    throw new AccountCreationError("Enter an account name of 1 to 100 characters.");
  }
  if (!isValidGenericAccountBase(input.baseProviderId)) {
    throw new AccountCreationError("Invalid base provider identifier.");
  }

  let validatedOptions = input.options;
  if (input.accountSupport.validateOptions) {
    const validation = await input.accountSupport.validateOptions(input.options);
    if (!validation.ok) {
      throw new AccountCreationError(validation.error);
    }
    if (validation.value !== undefined) {
      validatedOptions = validation.value;
    }
  }

  const providerId = `${input.baseProviderId}-account-${creationId}`;
  const accountDir = path.join(input.paseoHome, `${input.baseProviderId}-accounts`, providerId);
  const expectedEnv = await input.accountSupport.buildEnv({
    accountDir,
    options: validatedOptions,
  });

  const validateExistingShape = (
    existing: ExistingGenericProviderEntry,
  ): { env: Record<string, string>; label: string } => {
    if (existing.removed) {
      throw new AccountCreationError(
        "This local connection was removed. Restore it in Settings before signing in.",
      );
    }
    const envParsed = AccountEnvironmentSchema.safeParse(existing.env);
    if (existing.extends !== input.baseProviderId || !envParsed.success) {
      throw new AccountCreationError("This account identifier is already in use.");
    }
    if (typeof existing.label !== "string") {
      throw new AccountCreationError("The account configuration has no name.");
    }
    return { env: envParsed.data, label: existing.label };
  };

  const validateExisting = async (
    existing: ExistingGenericProviderEntry,
  ): Promise<{ providerId: string; name: string }> => {
    const { env, label } = validateExistingShape(existing);
    if (input.accountSupport.validateEnv) {
      if (
        !(await input.accountSupport.validateEnv(env, {
          accountDir,
          options: validatedOptions,
        }))
      ) {
        throw new AccountCreationError("This account identifier is already in use.");
      }
    } else if (!matchesExpectedAccountEnv(env, expectedEnv, accountDir)) {
      throw new AccountCreationError("This account identifier is already in use.");
    }
    return { providerId, name: label };
  };

  const existing = input.store.get().providers[providerId];
  if (existing) {
    const account = await validateExisting(existing);
    await input.accountSupport.prepareDirectory?.({ accountDir, realHome: homedir() });
    return account;
  }

  let concurrentExistingBinding: ExistingGenericProviderEntry | undefined;
  const saved = await input.store.createProviderAccountBinding(
    providerId,
    {
      extends: input.baseProviderId,
      label: name,
      enabled: true,
      env: expectedEnv,
    },
    (concurrentExisting) => {
      if (input.accountSupport.validateEnv) {
        validateExistingShape(concurrentExisting);
        concurrentExistingBinding = concurrentExisting;
        return;
      }
      const { env } = validateExistingShape(concurrentExisting);
      if (!matchesExpectedAccountEnv(env, expectedEnv, accountDir)) {
        throw new AccountCreationError("This account identifier is already in use.");
      }
    },
  );
  const label = saved.providers[providerId]?.label;
  const account = concurrentExistingBinding
    ? await validateExisting(concurrentExistingBinding)
    : { providerId, name: typeof label === "string" ? label : name };
  await input.accountSupport.prepareDirectory?.({ accountDir, realHome: homedir() });
  return account;
}
