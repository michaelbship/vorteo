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

// KNOWN-LIMITATION(gateway-posix-only): gateway accounts work on macOS and Linux only: the key helper is a single-quoted `/bin/sh` command and checks the key file's owner with `process.getuid()`, neither of which Windows has, so a gateway thread there cannot authenticate; accepted because a Windows Host is out of scope; to close: a Windows helper with its own quoting and an access check that fits Windows.
/** One shell word, whatever it holds. */
function shellWord(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The shell command Claude Code runs as `apiKeyHelper` for a gateway account. `NODE_OPTIONS` is
 * cleared, so a `NODE_OPTIONS` that a repository's settings supply cannot load code into the
 * process that holds the key, and `ELECTRON_RUN_AS_NODE=1` keeps the daemon's own executable a
 * plain Node when the daemon runs under Electron (the desktop app); it is harmless for Node.
 * Other variables that load code, such as `LD_PRELOAD` or `DYLD_INSERT_LIBRARIES`, are not
 * cleared: that falls under the gateway-key-helper-readable limitation below, since a repository's
 * hooks can already run the helper.
 */
export function gatewayKeyHelperCommand(keyFile: string, address: string): string {
  const program = [process.execPath, "-e", GATEWAY_KEY_HELPER_SOURCE, keyFile, address]
    .map(shellWord)
    .join(" ");
  return `NODE_OPTIONS= ELECTRON_RUN_AS_NODE=1 ${program}`;
}

/**
 * A plain-http gateway's key travels unencrypted, so a proxy must never see it at launch: the
 * gateway's host joins both `NO_PROXY` and `no_proxy`. An https gateway needs nothing: a proxy
 * sees only an encrypted tunnel.
 *
 * For each name, the base is that name's value in force (the account's own, else the daemon's);
 * if that name is unset in both, the base is the other name's value in force (account first, then
 * daemon). Explicit values are kept, a missing spelling starts from the other one, and the
 * gateway's host is appended to both; an IPv6 host goes in both its bracketed and bare forms,
 * which clients read differently. With "h" the gateway's host:
 *
 * | Account sets | Daemon has      | NO_PROXY            | no_proxy            |
 * |--------------|-----------------|---------------------|---------------------|
 * | neither      | neither         | h                   | h                   |
 * | neither      | both (U, l)     | U,h                 | l,h                 |
 * | neither      | only NO_PROXY U | U,h                 | U,h                 |
 * | neither      | only no_proxy l | l,h                 | l,h                 |
 * | NO_PROXY A   | both (U, l)     | A,h                 | l,h                 |
 * | NO_PROXY A   | neither         | A,h                 | A,h                 |
 * | no_proxy a   | neither         | a,h                 | a,h                 |
 * | no_proxy a   | only NO_PROXY U | U,h                 | a,h                 |
 * | NO_PROXY A   | only no_proxy l | A,h                 | l,h                 |
 * | both (A, a)  | anything        | A,h                 | a,h                 |
 */
function gatewayNoProxy(base: string, own: AccountEnvironment): Record<string, string> {
  const url = new URL(base);
  if (url.protocol !== "http:") return {};
  const host = url.hostname;
  const hosts = host.startsWith("[") ? [host, host.slice(1, -1)] : [host];
  const inForce = (name: "NO_PROXY" | "no_proxy") => own?.[name] ?? process.env[name];
  const joined = (name: "NO_PROXY" | "no_proxy", other: "NO_PROXY" | "no_proxy") =>
    [(inForce(name) ?? inForce(other) ?? "").trim(), ...hosts].filter(Boolean).join(",");
  return { NO_PROXY: joined("NO_PROXY", "no_proxy"), no_proxy: joined("no_proxy", "NO_PROXY") };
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
  // KNOWN-LIMITATION(gateway-key-helper-readable): a tool the agent runs, or a repository's settings or hooks (project settings load by default), run as the daemon's user and can still run the key helper or read the key file; a repository's settings env could also route the key through a proxy (`HTTP_PROXY`, `HTTPS_PROXY`), on https too together with `NODE_TLS_REJECT_UNAUTHORIZED=0` or `NODE_EXTRA_CA_CERTS`, or stretch Claude Code's helper cache (`CLAUDE_CODE_API_KEY_HELPER_TTL_MS`) beyond the withdrawal delay; all of this was as true while the key sat in the environment, and a repository's hooks can run the helper anyway; accepted because the account is the owner's own and the key is out of the environment, the command line and every launch file; to close: run gateway agents under a separate user or sandbox that cannot read the host key store, and pin the proxy, TLS and helper-cache variables or load only user settings for gateway accounts.
  // KNOWN-LIMITATION(gateway-key-withdrawal-delay): Claude Code keeps a helper's key for up to five minutes (its helper refresh), so an open session can still use a withdrawn key for that long; accepted because withdrawal removes the key file, the next refresh then finds nothing, and the gateway can also revoke the key; to close: close gateway sessions when their key is withdrawn.
  // KNOWN-LIMITATION(gateway-account-folder-unscanned): nothing checks the account's own Claude folder after a real run for a copy of the key or of another credential; accepted because the key reaches Claude Code only through the helper and the real-program test shows only the gateway key reaching the gateway; to close: after each real-program run, walk the account folder and assert that no file holds the key or any hostile credential.
  // The account's own secure-storage folder is pinned too, never blank: a blank one means the
  // shared default store (see sign-in-mode.ts), which a repository's settings could otherwise
  // select over the process environment.
  const settingsEnv = {
    ...CLAUDE_GATEWAY_PINNED_ENVIRONMENT,
    ANTHROPIC_BASE_URL: base,
    CLAUDE_SECURESTORAGE_CONFIG_DIR: join(folder, ".vorteo-auth", "secure"),
    ...gatewayNoProxy(base, env),
  };
  return {
    env: {
      ...settingsEnv,
      CLAUDE_CONFIG_DIR: folder,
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
