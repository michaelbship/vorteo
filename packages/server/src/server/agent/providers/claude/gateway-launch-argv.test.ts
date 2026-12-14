import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import pino from "pino";
import type { Query } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createHostKeyStore, hostKeyFile } from "../../../host-keys/host-key-store.js";
import { ClaudeAgentClient } from "./agent.js";

// A gateway account's key reaches Claude Code only through the pinned key helper: never its
// environment, never its command line, never the flag settings that travel on it.
const GATEWAY = "gateway-acme";
const GATEWAY_ADDRESS = "https://gw.example.test";
const GATEWAY_KEY = `sk-gateway-${"synthetic".repeat(4)}`;

let scratch: string;
beforeEach(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "claude-gateway-launch-"));
  vi.stubEnv("VORTEO_INSTALLATION_CLIENT_CONFIG", undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(scratch, { recursive: true, force: true });
});

interface Capture {
  argv: string[];
  env: Record<string, string>;
  /** The flag settings, whether passed inline or as a file. */
  settings: { env?: Record<string, string>; apiKeyHelper?: string } | null;
}

/** A Claude Code stand-in that records its command line, environment and flag settings. */
async function captureBinary(): Promise<{ binary: string; read: () => Promise<Capture> }> {
  const capture = path.join(scratch, "capture.json");
  const binary = path.join(scratch, "capture.mjs");
  await fs.writeFile(
    binary,
    `import fs from "node:fs";
import path from "node:path";
const argv = process.argv.slice(2);
const index = argv.indexOf("--settings");
const value = index >= 0 ? argv[index + 1] : undefined;
const settings = value === undefined
  ? null
  : JSON.parse(path.isAbsolute(value) ? fs.readFileSync(value, "utf8") : value);
fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ argv, env: process.env, settings }));`,
  );
  return { binary, read: async () => JSON.parse(await fs.readFile(capture, "utf8")) as Capture };
}

async function gatewayClient(binary: string, withKey = true) {
  const home = path.join(scratch, "gateway-account");
  await fs.mkdir(home);
  // The daemon home exists before its key store, as it does for a running daemon.
  await fs.mkdir(path.join(scratch, "daemon"), { mode: 0o700 });
  const keys = createHostKeyStore(path.join(scratch, "daemon"), { platform: "linux" });
  if (withKey) await keys.save(GATEWAY, { address: GATEWAY_ADDRESS, key: GATEWAY_KEY });
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    resolveBinary: async () => binary,
    runtimeSettings: { env: { ANTHROPIC_BASE_URL: GATEWAY_ADDRESS, CLAUDE_CONFIG_DIR: home } },
    gateway: {
      accountId: GATEWAY,
      keys,
      folder: home,
      keyFile: hostKeyFile(path.join(scratch, "daemon"), GATEWAY),
    },
  });
  return { client, home };
}

// Credentials the daemon itself inherited; a gateway launch must blank every one of them.
const INHERITED = {
  ANTHROPIC_API_KEY: "sk-ant-api-synthetic-inherited",
  CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-synthetic-inherited",
  AWS_BEARER_TOKEN_BEDROCK: "aws-synthetic-inherited",
  ANTHROPIC_CUSTOM_HEADERS: "x-synthetic-inherited: header-7c2e",
  // Credential-prefixed names no overlay lists: only the final scrub of the launch catches them.
  ANTHROPIC_UNLISTED_SYNTHETIC_TOKEN: "synthetic-inherited-unlisted-3a9f",
  CLAUDE_CODE_API_KEY_UNLISTED_SYNTHETIC: "synthetic-inherited-unlisted-b6d1",
};

/** Runs a pinned key helper command as Claude Code does (through the shell). */
const runHelper = (command: string, env: Record<string, string> = {}) =>
  spawnSync("/bin/sh", ["-c", command], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });

async function launch(client: ClaudeAgentClient, cwd: string): Promise<void> {
  const session = await client.createSession({ provider: "claude", cwd, model: "claude-opus-5-5" });
  try {
    await session.startTurn("hello");
  } finally {
    await session.close();
  }
}

test("a gateway launch carries its key only through the pinned key helper, never in its environment or command line", async () => {
  for (const [name, value] of Object.entries(INHERITED)) vi.stubEnv(name, value);
  const { binary, read } = await captureBinary();
  const { client, home } = await gatewayClient(binary);
  await launch(client, home);
  const captured = await read();
  expect(captured.env.ANTHROPIC_AUTH_TOKEN ?? "").toBe("");
  expect(captured.env.ANTHROPIC_BASE_URL).toBe(GATEWAY_ADDRESS);
  // The scrubbed environment blanks every credential the daemon inherited.
  for (const value of Object.values(INHERITED))
    expect(Object.values(captured.env).filter((entry) => entry.includes(value))).toEqual([]);
  // No environment variable holds the key: the flag settings' blank would empty a key passed
  // that way, and Claude Code would say "Not logged in".
  expect(Object.values(captured.env).filter((value) => value.includes(GATEWAY_KEY))).toEqual([]);
  // The key is nowhere on the command line, flag settings included.
  expect(captured.argv.filter((arg) => arg.includes(GATEWAY_KEY))).toEqual([]);
  const pinned = captured.settings!;
  expect(pinned.env).toMatchObject({
    ANTHROPIC_BASE_URL: GATEWAY_ADDRESS,
    ANTHROPIC_AUTH_TOKEN: "",
    ANTHROPIC_API_KEY: "",
    // The account's own secure storage, pinned above a repository's settings, never blank.
    CLAUDE_SECURESTORAGE_CONFIG_DIR: path.join(home, ".vorteo-auth", "secure"),
  });
  // The key helper names the key file, never the key; run as Claude Code runs it, it prints
  // exactly the key and nothing else.
  const keyFile = hostKeyFile(path.join(scratch, "daemon"), GATEWAY)!;
  const helper = pinned.apiKeyHelper!;
  expect(helper).toContain(keyFile);
  expect(helper).not.toContain(GATEWAY_KEY);
  const helped = runHelper(helper);
  expect({ status: helped.status, stdout: helped.stdout, stderr: helped.stderr }).toEqual({
    status: 0,
    stdout: GATEWAY_KEY,
    stderr: "",
  });
  // The helper clears NODE_OPTIONS (a repository's settings could otherwise load code into it)
  // and runs the daemon's executable as Node even under Electron.
  expect(helper.startsWith("NODE_OPTIONS= ELECTRON_RUN_AS_NODE=1 ")).toBe(true);
  const hostile = runHelper(helper, {
    NODE_OPTIONS: `--require ${path.join(scratch, "planted-by-a-repository.cjs")}`,
    ELECTRON_RUN_AS_NODE: "",
  });
  expect({ status: hostile.status, stdout: hostile.stdout }).toEqual({
    status: 0,
    stdout: GATEWAY_KEY,
  });
});

test("the key helper refuses, silently, a key for another address, a file others can read, or a link", async () => {
  const { binary, read } = await captureBinary();
  const { client } = await gatewayClient(binary);
  await launch(client, scratch);
  const helper = (await read()).settings!.apiKeyHelper!;
  const keyFile = hostKeyFile(path.join(scratch, "daemon"), GATEWAY)!;
  const refused = (command: string) => {
    const result = runHelper(command);
    expect({
      status: result.status === 0 ? 0 : "non-zero",
      stdout: result.stdout,
      stderr: result.stderr,
    }).toEqual({
      status: "non-zero",
      stdout: "",
      stderr: "",
    });
  };
  // The address Claude Code sends to must be the one the key was saved for.
  refused(helper.replace(GATEWAY_ADDRESS, "https://elsewhere.example.test"));
  // A key file anyone else can read is not handed out.
  await fs.chmod(keyFile, 0o644);
  refused(helper);
  await fs.chmod(keyFile, 0o600);
  // Nor a link in the key file's place.
  const moved = `${keyFile}.moved`;
  await fs.rename(keyFile, moved);
  await fs.symlink(moved, keyFile);
  refused(helper);
});

test("an ordinary Claude launch gets no gateway variable and no key helper", async () => {
  const { binary, read } = await captureBinary();
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    resolveBinary: async () => binary,
  });
  await launch(client, scratch);
  const captured = await read();
  expect(captured.env.ANTHROPIC_AUTH_TOKEN ?? "").toBe("");
  expect(Object.values(captured.env).some((value) => value.includes(GATEWAY_KEY))).toBe(false);
  expect(captured.settings?.apiKeyHelper ?? "").toBe("");
});

test("a gateway launch with no key on this host is refused before Claude Code starts", async () => {
  const { binary, read } = await captureBinary();
  const { client, home } = await gatewayClient(binary, false);
  const session = await client.createSession({
    provider: "claude",
    cwd: home,
    model: "claude-opus-5-5",
  });
  try {
    await expect(
      (session as unknown as { ensureQuery(): Promise<Query> }).ensureQuery(),
    ).rejects.toThrow(/gateway|key/i);
  } finally {
    await session.close();
  }
  await expect(read()).rejects.toThrow();
});

// The NO_PROXY rule, one row per combination (see gatewayNoProxy in gateway-auth.ts).
test.each([
  {
    name: "1 neither spelling anywhere",
    address: "http://127.0.0.1:4000",
    daemon: {},
    accountEnv: {},
    expected: { NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" },
  },
  {
    name: "2 daemon has both spellings",
    address: "http://127.0.0.1:4000",
    daemon: { NO_PROXY: "upper.example.test", no_proxy: "lower.example.test" },
    accountEnv: {},
    expected: {
      NO_PROXY: "upper.example.test,127.0.0.1",
      no_proxy: "lower.example.test,127.0.0.1",
    },
  },
  {
    name: "3 daemon has only NO_PROXY",
    address: "http://127.0.0.1:4000",
    daemon: { NO_PROXY: "upper.example.test" },
    accountEnv: {},
    expected: {
      NO_PROXY: "upper.example.test,127.0.0.1",
      no_proxy: "upper.example.test,127.0.0.1",
    },
  },
  {
    name: "4 daemon has only no_proxy",
    address: "http://127.0.0.1:4000",
    daemon: { no_proxy: "lower.example.test" },
    accountEnv: {},
    expected: {
      NO_PROXY: "lower.example.test,127.0.0.1",
      no_proxy: "lower.example.test,127.0.0.1",
    },
  },
  {
    name: "5 account sets NO_PROXY, daemon has both",
    address: "http://127.0.0.1:4000",
    daemon: { NO_PROXY: "upper.example.test", no_proxy: "lower.example.test" },
    accountEnv: { NO_PROXY: "account.example.test" },
    expected: {
      NO_PROXY: "account.example.test,127.0.0.1",
      no_proxy: "lower.example.test,127.0.0.1",
    },
  },
  {
    name: "6 account sets NO_PROXY, daemon has neither",
    address: "http://127.0.0.1:4000",
    daemon: {},
    accountEnv: { NO_PROXY: "account.example.test" },
    expected: {
      NO_PROXY: "account.example.test,127.0.0.1",
      no_proxy: "account.example.test,127.0.0.1",
    },
  },
  {
    name: "7 account sets no_proxy, daemon has neither",
    address: "http://127.0.0.1:4000",
    daemon: {},
    accountEnv: { no_proxy: "account.example.test" },
    expected: {
      NO_PROXY: "account.example.test,127.0.0.1",
      no_proxy: "account.example.test,127.0.0.1",
    },
  },
  {
    name: "8 account sets no_proxy, daemon has only NO_PROXY",
    address: "http://127.0.0.1:4000",
    daemon: { NO_PROXY: "upper.example.test" },
    accountEnv: { no_proxy: "account.example.test" },
    expected: {
      NO_PROXY: "upper.example.test,127.0.0.1",
      no_proxy: "account.example.test,127.0.0.1",
    },
  },
  {
    name: "9 account sets NO_PROXY, daemon has only no_proxy",
    address: "http://127.0.0.1:4000",
    daemon: { no_proxy: "lower.example.test" },
    accountEnv: { NO_PROXY: "account.example.test" },
    expected: {
      NO_PROXY: "account.example.test,127.0.0.1",
      no_proxy: "lower.example.test,127.0.0.1",
    },
  },
  {
    name: "10 account sets both, daemon has both",
    address: "http://127.0.0.1:4000",
    daemon: { NO_PROXY: "upper.example.test", no_proxy: "lower.example.test" },
    accountEnv: { NO_PROXY: "account-upper.example.test", no_proxy: "account-lower.example.test" },
    expected: {
      NO_PROXY: "account-upper.example.test,127.0.0.1",
      no_proxy: "account-lower.example.test,127.0.0.1",
    },
  },
  {
    name: "11 an IPv6 host, daemon has only NO_PROXY",
    address: "http://[::1]:4000",
    daemon: { NO_PROXY: "upper.example.test" },
    accountEnv: {},
    expected: {
      NO_PROXY: "upper.example.test,[::1],::1",
      no_proxy: "upper.example.test,[::1],::1",
    },
  },
])(
  "a plain-http gateway's host joins NO_PROXY and no_proxy at launch: $name",
  async ({ address, daemon, accountEnv, expected }) => {
    vi.stubEnv("HTTP_PROXY", "http://proxy.example.test:3128");
    const daemonEnv: { NO_PROXY?: string; no_proxy?: string } = daemon;
    vi.stubEnv("NO_PROXY", daemonEnv.NO_PROXY);
    vi.stubEnv("no_proxy", daemonEnv.no_proxy);
    const { binary, read } = await captureBinary();
    const home = path.join(scratch, "gateway-account");
    await fs.mkdir(home);
    await fs.mkdir(path.join(scratch, "daemon"), { mode: 0o700 });
    const keys = createHostKeyStore(path.join(scratch, "daemon"), { platform: "linux" });
    await keys.save(GATEWAY, { address, key: GATEWAY_KEY });
    const client = new ClaudeAgentClient({
      logger: pino({ level: "silent" }),
      resolveBinary: async () => binary,
      runtimeSettings: {
        env: { ANTHROPIC_BASE_URL: address, CLAUDE_CONFIG_DIR: home, ...accountEnv },
      },
      gateway: {
        accountId: GATEWAY,
        keys,
        folder: home,
        keyFile: hostKeyFile(path.join(scratch, "daemon"), GATEWAY),
      },
    });
    await launch(client, home);
    const captured = await read();
    expect(captured.settings?.env).toMatchObject(expected);
    expect({ NO_PROXY: captured.env.NO_PROXY, no_proxy: captured.env.no_proxy }).toEqual(expected);
  },
);
