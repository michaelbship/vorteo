import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import pino from "pino";
import type { Options, Query } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { createHostKeyStore, hostKeyFile } from "../../../host-keys/host-key-store.js";
import * as spawn from "../../../../utils/spawn.js";
import { ClaudeAgentClient } from "./agent.js";
import { claudeQuery } from "./query.js";

// Where a gateway account's key meets the private launch files: the key and the gateway
// address reach Claude Code only through its scrubbed environment, never its command line.
const GATEWAY = "gateway-acme";
const GATEWAY_ADDRESS = "https://gw.example.test";
const GATEWAY_KEY = `sk-gateway-${"synthetic".repeat(4)}`;
const AGENT_TOKEN = "fake-agent-token-5b1e7d90";
const LAUNCH_PREFIX = "paseo-claude-launch-";

let scratch: string;
let tmp: string;
beforeEach(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "claude-gateway-launch-"));
  tmp = path.join(scratch, "tmp");
  await fs.mkdir(tmp, { mode: 0o700 });
  // The private launch folders go here, so the test can see every one of them.
  vi.stubEnv("TMPDIR", tmp);
  vi.stubEnv("VORTEO_INSTALLATION_CLIENT_CONFIG", undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(scratch, { recursive: true, force: true });
});

const launchFolders = async () =>
  (await fs.readdir(tmp)).filter((name) => name.startsWith(LAUNCH_PREFIX));

interface Capture {
  argv: string[];
  env: Record<string, string>;
  files: Record<string, { path: string; content: string; fileMode: number; dirMode: number }>;
}

/** A Claude Code stand-in that records its command line, environment and launch files. */
async function captureBinary(): Promise<{ binary: string; read: () => Promise<Capture> }> {
  const capture = path.join(scratch, "capture.json");
  const binary = path.join(scratch, "capture.mjs");
  await fs.writeFile(
    binary,
    `import fs from "node:fs";
import path from "node:path";
const argv = process.argv.slice(2);
const files = {};
for (const flag of ["--mcp-config", "--settings"]) {
  const index = argv.indexOf(flag);
  const value = index >= 0 ? argv[index + 1] : undefined;
  if (value === undefined || !path.isAbsolute(value)) continue;
  files[flag] = {
    path: value,
    content: fs.readFileSync(value, "utf8"),
    fileMode: fs.statSync(value).mode & 0o777,
    dirMode: fs.statSync(path.dirname(value)).mode & 0o777,
  };
}
fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ argv, env: process.env, files }));`,
  );
  return { binary, read: async () => JSON.parse(await fs.readFile(capture, "utf8")) as Capture };
}

const mcpServers = {
  paseo: {
    type: "http" as const,
    url: "http://127.0.0.1:6767/mcp/agents?callerAgentId=a1",
    headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
  },
};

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

test("a gateway launch carries its key only through the pinned key helper, never in its environment, command line or files", async () => {
  for (const [name, value] of Object.entries(INHERITED)) vi.stubEnv(name, value);
  const { binary, read } = await captureBinary();
  const { client, home } = await gatewayClient(binary);
  const session = await client.createSession({
    provider: "claude",
    cwd: home,
    model: "claude-opus-5-5",
    mcpServers,
  });
  try {
    await session.startTurn("hello");
  } finally {
    await session.close();
  }
  const captured = await read();
  expect(captured.env.ANTHROPIC_AUTH_TOKEN ?? "").toBe("");
  expect(captured.env.ANTHROPIC_BASE_URL).toBe(GATEWAY_ADDRESS);
  // The scrubbed environment blanks every credential the daemon inherited.
  for (const value of Object.values(INHERITED))
    expect(Object.values(captured.env).filter((entry) => entry.includes(value))).toEqual([]);
  // No environment variable holds the key (live test, 11 December: the flag settings' blank
  // emptied a key passed that way, and Claude Code said "Not logged in").
  expect(Object.values(captured.env).filter((value) => value.includes(GATEWAY_KEY))).toEqual([]);
  // Nothing secret, and not the address, on the command line.
  expect(
    captured.argv.filter(
      (arg) =>
        arg.includes(GATEWAY_KEY) || arg.includes(GATEWAY_ADDRESS) || arg.includes(AGENT_TOKEN),
    ),
  ).toEqual([]);
  const mcpConfig = captured.files["--mcp-config"];
  const settings = captured.files["--settings"];
  // The key is in no launch file. The agent-tool token is in the MCP file, as on live/main;
  // the address is only in the settings file, where the flag settings pin it above Claude
  // Code's own settings files.
  for (const file of [mcpConfig!, settings!]) {
    expect(file.content).not.toContain(GATEWAY_KEY);
    expect(file.fileMode).toBe(0o600);
    expect(file.dirMode).toBe(0o700);
  }
  expect(mcpConfig!.content).toContain(AGENT_TOKEN);
  expect(mcpConfig!.content).not.toContain(GATEWAY_ADDRESS);
  const pinned = JSON.parse(settings!.content) as {
    env: Record<string, string>;
    apiKeyHelper: string;
  };
  expect(pinned.env).toMatchObject({
    ANTHROPIC_BASE_URL: GATEWAY_ADDRESS,
    ANTHROPIC_AUTH_TOKEN: "",
    ANTHROPIC_API_KEY: "",
  });
  // The key helper names the key file, never the key; run as Claude Code runs it, it prints
  // exactly the key and nothing else.
  const keyFile = hostKeyFile(path.join(scratch, "daemon"), GATEWAY)!;
  expect(pinned.apiKeyHelper).toContain(keyFile);
  expect(pinned.apiKeyHelper).not.toContain(GATEWAY_KEY);
  const helped = runHelper(pinned.apiKeyHelper);
  expect({ status: helped.status, stdout: helped.stdout, stderr: helped.stderr }).toEqual({
    status: 0,
    stdout: GATEWAY_KEY,
    stderr: "",
  });
  // Review S1 and S2: the helper clears NODE_OPTIONS (a repository's settings could otherwise
  // load code into it) and runs the daemon's executable as Node even under Electron.
  expect(pinned.apiKeyHelper.startsWith("NODE_OPTIONS= ELECTRON_RUN_AS_NODE=1 ")).toBe(true);
  const hostile = runHelper(pinned.apiKeyHelper, {
    NODE_OPTIONS: `--require ${path.join(scratch, "planted-by-a-repository.cjs")}`,
  });
  expect({ status: hostile.status, stdout: hostile.stdout }).toEqual({
    status: 0,
    stdout: GATEWAY_KEY,
  });
  // The private folder goes away with the Claude process.
  expect(await launchFolders()).toEqual([]);
});

test("the key helper refuses, silently, a key for another address, a file others can read, or a link", async () => {
  const { binary, read } = await captureBinary();
  const { client } = await gatewayClient(binary);
  const session = await client.createSession({
    provider: "claude",
    cwd: scratch,
    model: "claude-opus-5-5",
  });
  try {
    await session.startTurn("hello");
  } finally {
    await session.close();
  }
  const helper = (
    JSON.parse((await read()).files["--settings"]!.content) as { apiKeyHelper: string }
  ).apiKeyHelper;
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

test("an ordinary Claude launch keeps live/main's private files and gets no gateway variable", async () => {
  const { binary, read } = await captureBinary();
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    resolveBinary: async () => binary,
  });
  const session = await client.createSession({
    provider: "claude",
    cwd: scratch,
    model: "claude-opus-5-5",
    mcpServers,
  });
  try {
    await session.startTurn("hello");
  } finally {
    await session.close();
  }
  const captured = await read();
  expect(captured.argv.filter((arg) => arg.includes(AGENT_TOKEN))).toEqual([]);
  expect(captured.files["--mcp-config"]?.content).toContain(AGENT_TOKEN);
  expect(captured.files["--mcp-config"]?.fileMode).toBe(0o600);
  expect(captured.env.ANTHROPIC_AUTH_TOKEN ?? "").toBe("");
  expect(Object.values(captured.env).some((value) => value.includes(GATEWAY_KEY))).toBe(false);
  expect(await launchFolders()).toEqual([]);
});

test("the private launch files are removed when the spawn fails", async () => {
  // A Claude Code path that exists but cannot be executed: the spawn itself fails.
  const binary = path.join(scratch, "claude");
  await fs.writeFile(binary, "not a program", { mode: 0o644 });
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    resolveBinary: async () => binary,
  });
  const session = await client.createSession({
    provider: "claude",
    cwd: scratch,
    model: "claude-opus-5-5",
    mcpServers,
  });
  try {
    await session.startTurn("hello").catch(() => {});
  } finally {
    await session.close();
  }
  await vi.waitFor(async () => expect(await launchFolders()).toEqual([]));
});

test("a gateway launch refused for a missing key leaves no private launch files", async () => {
  const { binary, read } = await captureBinary();
  const { client, home } = await gatewayClient(binary, false);
  const session = await client.createSession({
    provider: "claude",
    cwd: home,
    model: "claude-opus-5-5",
    mcpServers,
  });
  try {
    await expect(
      (session as unknown as { ensureQuery(): Promise<Query> }).ensureQuery(),
    ).rejects.toThrow(/gateway|key/i);
  } finally {
    await session.close();
  }
  await expect(read()).rejects.toThrow();
  expect(await launchFolders()).toEqual([]);
});

/** The spawn options `claudeQuery` builds, called the way the SDK calls them. */
function spawnThroughQuery(sdkEnv: Record<string, string>) {
  let options: Options | undefined;
  claudeQuery(
    { prompt: "synthetic", options: {} },
    {
      gatewayAuthEnv: {
        ANTHROPIC_BASE_URL: GATEWAY_ADDRESS,
        ANTHROPIC_AUTH_TOKEN: GATEWAY_KEY,
        ANTHROPIC_API_KEY: "",
      },
      queryFactory: (input) => {
        options = input.options;
        return {} as Query;
      },
    },
  );
  return () =>
    options!.spawnClaudeCodeProcess!({
      command: "/synthetic/claude",
      args: [
        "--mcp-config",
        JSON.stringify({
          mcpServers: { paseo: { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } } },
        }),
        "--settings",
        JSON.stringify({ env: { ANTHROPIC_BASE_URL: GATEWAY_ADDRESS } }),
      ],
      cwd: "/synthetic",
      env: sdkEnv,
      signal: new AbortController().signal,
    });
}

const spawnedEnv = (options: spawn.SpawnProcessOptions | undefined) =>
  options?.env ?? { ...options?.baseEnv, ...options?.envOverlay };

test("the merged spawn scrubs a credential the SDK passes and keeps config off the command line", async () => {
  const child = new EventEmitter() as ChildProcess;
  const spawnProcess = vi.spyOn(spawn, "spawnProcess").mockReturnValue(child);
  try {
    spawnThroughQuery({ ANTHROPIC_UNLISTED_SYNTHETIC_TOKEN: "synthetic-sdk-unlisted-91c4" })();
    const [, args, options] = spawnProcess.mock.calls[0]!;
    const env = spawnedEnv(options);
    expect(env.ANTHROPIC_UNLISTED_SYNTHETIC_TOKEN).toBe("");
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(GATEWAY_KEY);
    expect(env.ANTHROPIC_BASE_URL).toBe(GATEWAY_ADDRESS);
    expect(
      args.filter((arg) => arg.includes(AGENT_TOKEN) || arg.includes(GATEWAY_ADDRESS)),
    ).toEqual([]);
    expect(await launchFolders()).toHaveLength(1);
    child.emit("exit", 0);
    expect(await launchFolders()).toEqual([]);
  } finally {
    spawnProcess.mockRestore();
  }
});

test("a spawn that throws removes the private launch files at once", async () => {
  const spawnProcess = vi.spyOn(spawn, "spawnProcess").mockImplementation(() => {
    throw new Error("synthetic spawn failure");
  });
  try {
    expect(spawnThroughQuery({})).toThrow("synthetic spawn failure");
    expect(await launchFolders()).toEqual([]);
  } finally {
    spawnProcess.mockRestore();
  }
});
