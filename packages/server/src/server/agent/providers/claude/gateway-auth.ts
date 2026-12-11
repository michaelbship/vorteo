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
  /**
   * The account's key file in the host key store (`hostKeyFile`), which the launch's key helper
   * reads. Without it the account cannot start.
   */
  keyFile?: string;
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
  /** Applied last to the process environment. Never the key. */
  env: Record<string, string>;
  /** Pinned in the inline flag settings, which rank above settings files. Never the key. */
  settingsEnv: Record<string, string>;
  /** Pinned in the flag settings: the command that prints the key. Never the key itself. */
  apiKeyHelper: string;
  key: string;
}

/**
 * The key helper Claude Code runs to get the gateway key. It prints the key only when the file
 * passes the host key store's own checks (a regular file of this user that nobody else can
 * read, not a link, with one name) and holds a key saved for the address given at launch, the
 * one the flag settings pin as `ANTHROPIC_BASE_URL`. It does not see where Claude Code actually
 * sends; after a key is saved again for another address, an older helper refuses.
 * It prints nothing else and exits non-zero on any doubt, so no part of a key reaches a log.
 * Plain script code without single quotes, run with `node -e`; arguments are the file and the
 * address.
 */
const GATEWAY_KEY_HELPER_SOURCE = [
  "try{",
  'const fs=require("node:fs");const c=fs.constants;',
  "const file=process.argv[1];const asked=process.argv[2];",
  "const norm=(a)=>{try{const u=new URL(String(a).trim());",
  'if(u.protocol!=="https:"&&u.protocol!=="http:")return null;',
  "if(u.username||u.password||u.search||u.hash)return null;",
  'return u.protocol+"//"+u.host+u.pathname.replace(/\\/+$/,"")}catch(e){return null}};',
  "const fd=fs.openSync(file,c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK);",
  "const st=fs.fstatSync(fd);",
  "if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)!==0)process.exit(1);",
  'const r=JSON.parse(fs.readFileSync(fd,"utf8"));fs.closeSync(fd);',
  "const saved=norm(r&&r.address);",
  'if(typeof r.key!=="string"||!r.key||saved===null||saved!==norm(asked))process.exit(1);',
  "process.stdout.write(r.key);",
  "}catch(e){process.exit(1)}",
].join("");

/** One shell word, whatever it holds. */
function shellWord(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The shell command Claude Code runs as `apiKeyHelper` for a gateway account. `NODE_OPTIONS` is
 * cleared, so settings a repository supplies cannot load code into the process that holds the
 * key, and `ELECTRON_RUN_AS_NODE=1` keeps the daemon's own executable a plain Node when the
 * daemon runs under Electron (the desktop app); it is harmless for Node.
 */
export function gatewayKeyHelperCommand(keyFile: string, address: string): string {
  const program = [process.execPath, "-e", GATEWAY_KEY_HELPER_SOURCE, keyFile, address]
    .map(shellWord)
    .join(" ");
  return `NODE_OPTIONS= ELECTRON_RUN_AS_NODE=1 ${program}`;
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
  if (!account.keys || !account.keyFile)
    throw new ClaudeGatewayError("This host cannot read model gateway keys.");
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
  // Every credential variable stays blank in the flag settings, which rank above the account's
  // user settings, a repository's project settings and the process environment. The key comes
  // only from the pinned key helper, which those cannot replace: a settings file's `env` would
  // otherwise override a key in the environment, and an empty one there is "Not logged in".
  // KNOWN-LIMITATION(gateway-key-helper-readable): a tool the agent runs, or a repository's settings or hooks (project settings load by default), run as the daemon's user and can still run the key helper or read the key file, and a proxy a repository's settings set (`HTTP_PROXY`, `HTTPS_PROXY`) would see the key on a plain-http gateway; all of this was as true while the key sat in the environment; accepted because the account is the owner's own and the key is out of the environment, the command line and every launch file; to close: run gateway agents under a separate user or sandbox that cannot read the host key store, and pin the proxy variables or load only user settings for gateway accounts.
  // KNOWN-LIMITATION(gateway-key-withdrawal-delay): Claude Code keeps a helper's key for up to five minutes (its helper refresh), so an open session can still use a withdrawn key for that long; accepted because withdrawal removes the key file, the next refresh then finds nothing, and the gateway can also revoke the key; to close: close gateway sessions when their key is withdrawn.
  const settingsEnv = { ...CLAUDE_GATEWAY_PINNED_ENVIRONMENT, ANTHROPIC_BASE_URL: base };
  return {
    env: {
      ...settingsEnv,
      CLAUDE_CONFIG_DIR: folder,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: join(folder, ".vorteo-auth", "secure"),
    },
    settingsEnv,
    apiKeyHelper: gatewayKeyHelperCommand(account.keyFile, found.address),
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
