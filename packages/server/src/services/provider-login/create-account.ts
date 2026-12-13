import path from "node:path";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type {
  GatewayAccountCreateInput,
  GatewayAccountCreated,
} from "@getpaseo/protocol/provider-login";
import type { ProviderAccountSupport } from "@getpaseo/plugin/server/provider";
import { ProviderGatewaySchema } from "@getpaseo/protocol/provider-config";
import { z } from "zod";
import type { DaemonConfigStore } from "../../server/daemon-config-store.js";
import {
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
  return createAccount(input, "claude", "CLAUDE_CONFIG_DIR", input.signIn ?? "setup-token");
}

/** Additional subscription accounts must not use credentials inherited from the daemon. */
function claudeAccountEnvironment(home: string, signIn: ClaudeSignInMode): Record<string, string> {
  return {
    CLAUDE_CONFIG_DIR: home,
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: "",
    CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR: "",
    CLAUDE_CODE_USE_BEDROCK: "0",
    CLAUDE_CODE_USE_VERTEX: "0",
    CLAUDE_CODE_USE_FOUNDRY: "0",
    ANTHROPIC_BASE_URL: "https://api.anthropic.com",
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

/**
 * Switches a managed setup-token binding to full sign-in in place: same provider ID, same
 * CLAUDE_CONFIG_DIR and history, other env entries kept. It runs only after the installation
 * definition records `signIn: "full"`, which the coordinator writes after a verified sign-in, so
 * no client can drop a working setup token without one. A missing binding is created as full.
 */
export async function upgradeClaudeAccount(
  input: ClaudeAccountUpgradeInput,
): Promise<{ providerId: string; name: string }> {
  const creationId = z.string().uuid().parse(input.creationId);
  const providerId = `claude-account-${creationId}`;
  const home = path.join(input.paseoHome, "claude-accounts", providerId);
  const existing = input.store.get().providers[providerId];
  if (!existing) return createClaudeAccount({ ...input, signIn: "full" });
  if (existing.removed)
    throw new AccountCreationError(
      "This local connection was removed. Restore it in Settings before signing in.",
    );
  const env = AccountEnvironmentSchema.safeParse(existing.env);
  if (existing.extends !== "claude" || !env.success || env.data.CLAUDE_CONFIG_DIR !== home)
    throw new AccountCreationError("This account identifier is already in use.");
  if (typeof existing.label !== "string")
    throw new AccountCreationError("The account configuration has no name.");
  const result = { providerId, name: existing.label };
  if (claudeSignInMode(env.data) === "full") return result;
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
  // Written first so a retry after a failed env write still reaches running sessions, which move
  // from the setup token to the full sign-in on their next turn.
  markClaudeAccountFullSignIn(home);
  input.store.replaceProviderEnv(providerId, {
    ...env.data,
    ...claudeAccountEnvironment(home, "full"),
  });
  return result;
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

const GENERIC_BASE_PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

type MaybePromise<T> = T | Promise<T>;

export type AsyncCapableProviderAccountSupport = Omit<
  ProviderAccountSupport,
  "buildEnv" | "validateEnv" | "validateOptions"
> & {
  buildEnv(
    context: Parameters<ProviderAccountSupport["buildEnv"]>[0],
  ): MaybePromise<Awaited<ReturnType<ProviderAccountSupport["buildEnv"]>>>;
  validateEnv?: (
    ...args: Parameters<NonNullable<ProviderAccountSupport["validateEnv"]>>
  ) => MaybePromise<Awaited<ReturnType<NonNullable<ProviderAccountSupport["validateEnv"]>>>>;
  validateOptions?: (
    ...args: Parameters<NonNullable<ProviderAccountSupport["validateOptions"]>>
  ) => MaybePromise<Awaited<ReturnType<NonNullable<ProviderAccountSupport["validateOptions"]>>>>;
};

export interface GenericAccountCreationInput extends AccountCreationInput {
  baseProviderId: string;
  options?: Readonly<Record<string, JsonValue>>;
  accountSupport: AsyncCapableProviderAccountSupport;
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
  if (!GENERIC_BASE_PROVIDER_ID_PATTERN.test(input.baseProviderId)) {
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
    return await validateExisting(existing);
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
  if (concurrentExistingBinding) {
    return await validateExisting(concurrentExistingBinding);
  }
  const label = saved.providers[providerId]?.label;
  return { providerId, name: typeof label === "string" ? label : name };
}
