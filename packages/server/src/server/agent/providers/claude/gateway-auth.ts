import { join, resolve } from "node:path";

import { gatewayAddressAllowed } from "../../../gateway/gateway-address.js";
import { normalizeGatewayAddress } from "../../../gateway/gateway-client.js";
import type { GatewaySource } from "../../../gateway/gateway-source.js";
import type { HostKeyStore } from "../../../host-keys/host-key-store.js";
import { CLAUDE_INHERITED_CREDENTIAL_BLANKS, CLAUDE_OAUTH_OVERRIDES } from "./sign-in-mode.js";

/**
 * A Claude Code account that reaches a model gateway. Its key comes only from the daemon's one
 * host key store, for this account and for the address it was saved for.
 */
export interface ClaudeGatewayAccount {
  /** The account's provider id, which names its key. */
  accountId: string;
  /** The daemon's host key store. Without it the account cannot start. */
  keys?: HostKeyStore;
  /** The owner allowed the key over plain http to another machine. */
  plainHttp?: boolean;
  /** The account's own Claude folder under the daemon home. Without it the account cannot start. */
  folder?: string;
  /** Where its models come from: the gateway's own list. */
  source?: GatewaySource;
  /** Model ids from the gateway's list that this account leaves out. */
  hiddenModels?: readonly string[];
}

/** A gateway account cannot start or sign in. Never carries a key or an address. */
export class ClaudeGatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeGatewayError";
  }
}

type AccountEnvironment = Readonly<Record<string, string | undefined>> | undefined;

/**
 * The non-secret part of every gateway launch: each vendor credential and OAuth override blanked,
 * the full-sign-in marker cleared and non-essential traffic to Anthropic off. One list, shared by
 * the launch, the flag settings and the account's own settings when it is created.
 */
export const CLAUDE_GATEWAY_PINNED_ENVIRONMENT: Readonly<Record<string, string>> = {
  ...CLAUDE_INHERITED_CREDENTIAL_BLANKS,
  ...Object.fromEntries(
    CLAUDE_OAUTH_OVERRIDES.filter((name) => name !== "CLAUDE_SECURESTORAGE_CONFIG_DIR").map(
      (name) => [name, ""],
    ),
  ),
  ANTHROPIC_CUSTOM_HEADERS: "",
  VORTEO_CLAUDE_SIGN_IN: "",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

/** Names an inherited variable can carry a vendor credential or switch under. */
const CREDENTIAL_PREFIXES = [
  "ANTHROPIC_",
  "CLAUDE_CODE_OAUTH",
  "CLAUDE_CODE_API_KEY",
  "CLAUDE_CODE_USE_",
  "AWS_BEARER_TOKEN_BEDROCK",
];

/** What a gateway launch adds to Claude Code's environment and pins in its flag settings. */
export interface ClaudeGatewayLaunch {
  /** Applied last to the process environment. Holds the key. */
  env: Record<string, string>;
  /** Pinned in the inline flag settings, which rank above settings files. Never the key. */
  settingsEnv: Record<string, string>;
  key: string;
}

/**
 * The launch for a gateway account. Throws before any process starts when the account's Claude
 * folder is not its own, it has no address, the address is plain http on another machine without
 * the opt-in, or no key is saved for that address.
 *
 * `env` is the account's own settings: a gateway account takes none from the built-in entry.
 */
export async function claudeGatewayEnvironment(
  account: ClaudeGatewayAccount,
  env: AccountEnvironment,
): Promise<ClaudeGatewayLaunch> {
  const folder = env?.CLAUDE_CONFIG_DIR?.trim();
  if (!folder || !account.folder || resolve(folder) !== resolve(account.folder)) {
    throw new ClaudeGatewayError("A model gateway account needs its own Claude folder.");
  }
  const address = env?.ANTHROPIC_BASE_URL?.trim();
  if (!address) {
    throw new ClaudeGatewayError("A model gateway account needs its gateway's address.");
  }
  if (!gatewayAddressAllowed(address, account.plainHttp === true)) {
    throw new ClaudeGatewayError(
      "This model gateway's address is plain http on another machine, which this account does not allow.",
    );
  }
  if (!account.keys) throw new ClaudeGatewayError("This host cannot read model gateway keys.");
  const found = await account.keys.keyFor(account.accountId, address);
  if (found.outcome === "missing") {
    throw new ClaudeGatewayError("This model gateway account has no key on this host.");
  }
  if (found.outcome === "address_changed") {
    throw new ClaudeGatewayError(
      "This model gateway's address changed. Enter its key again for the new address.",
    );
  }
  // Claude Code adds `/v1/...` itself, as the model list does, so a pasted `/v1` is dropped.
  const base = normalizeGatewayAddress(found.address) ?? found.address;
  const settingsEnv = { ...CLAUDE_GATEWAY_PINNED_ENVIRONMENT, ANTHROPIC_BASE_URL: base };
  return {
    env: {
      ...settingsEnv,
      CLAUDE_CONFIG_DIR: folder,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: join(folder, ".vorteo-auth", "secure"),
      // KNOWN-LIMITATION(gateway-key-in-agent-env): the key is in the Claude Code environment, so tools the agent runs can read it, and an open session keeps it after withdrawal; accepted because Claude Code takes a gateway key only from its environment and the account is the owner's own; to close: supply the key through an apiKeyHelper that reads the key file, and close gateway sessions when a key is withdrawn.
      ANTHROPIC_AUTH_TOKEN: found.key,
    },
    settingsEnv,
    key: found.key,
  };
}

/**
 * The process environment for a gateway launch: every inherited variable that can carry a vendor
 * credential is blanked unless the account set it itself, then the launch's own values go last.
 */
export function claudeGatewayProcessEnvironment(
  inherited: Readonly<Record<string, string | undefined>> | undefined,
  own: AccountEnvironment,
  launch: Readonly<Record<string, string>>,
): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = { ...inherited };
  for (const name of Object.keys(result)) {
    if (Object.hasOwn(launch, name) || (own && Object.hasOwn(own, name))) continue;
    if (CREDENTIAL_PREFIXES.some((prefix) => name.startsWith(prefix))) result[name] = "";
  }
  return { ...result, ...launch };
}
