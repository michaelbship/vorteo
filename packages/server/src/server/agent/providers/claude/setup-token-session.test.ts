import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import pino from "pino";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import type { Query } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeAgentClient } from "./agent.js";
import { claudeSetupTokenStore, markClaudeAccountFullSignIn } from "./setup-token-runtime.js";
import type { ClaudeQueryInput } from "./query.js";
import { createHostKeyStore, hostKeyFile } from "../../../host-keys/host-key-store.js";

beforeEach(() => vi.stubEnv("VORTEO_INSTALLATION_CLIENT_CONFIG", undefined));
afterEach(() => vi.unstubAllEnvs());

test("renewal replaces the process credential and resumes the existing conversation", async () => {
  const home = await mkdtemp(join(tmpdir(), "claude-session-credential-"));
  const token = { version: 1, accessToken: `sk-ant-oat01-${"synthetic".repeat(8)}`, createdAt: 1 };
  const closed = vi.fn();
  const queryFactory = vi.fn(
    (_input: ClaudeQueryInput) =>
      ({ close: closed, return: async () => ({ done: true }) }) as unknown as Query,
  );
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    queryFactory,
    resolveBinary: async () => "/not-executed",
    runtimeSettings: { env: { CLAUDE_CONFIG_DIR: home, ANTHROPIC_API_KEY: "synthetic-wrong-key" } },
  });
  const session = await client.createSession({ provider: "claude", cwd: home });
  const internal = session as unknown as {
    ensureQuery(): Promise<Query>;
    claudeSessionId: string | null;
  };
  try {
    await claudeSetupTokenStore(home).write(token);
    await internal.ensureQuery();
    const first = queryFactory.mock.calls[0]![0].options;
    expect(first.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(token.accessToken);
    expect(first.env?.ANTHROPIC_API_KEY).toBe("");
    expect(first.env?.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(join(home, ".vorteo-auth", "secure"));
    await internal.ensureQuery();
    expect(queryFactory).toHaveBeenCalledTimes(1);
    internal.claudeSessionId = "11111111-1111-4111-8111-111111111111";
    const renewed = { ...token, accessToken: `sk-ant-oat01-${"renewed".repeat(8)}`, createdAt: 2 };
    await claudeSetupTokenStore(home).write(renewed);
    await internal.ensureQuery();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(queryFactory).toHaveBeenCalledTimes(2);
    expect(queryFactory.mock.calls[1]![0].options).toMatchObject({
      resume: internal.claudeSessionId,
      env: { CLAUDE_CODE_OAUTH_TOKEN: renewed.accessToken },
    });
  } finally {
    await session.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("a running session follows its account to full sign-in and resumes the same conversation", async () => {
  const home = await mkdtemp(join(tmpdir(), "claude-session-upgrade-"));
  const token = { version: 1, accessToken: `sk-ant-oat01-${"synthetic".repeat(8)}`, createdAt: 1 };
  const closed = vi.fn();
  const queryFactory = vi.fn(
    (_input: ClaudeQueryInput) =>
      ({ close: closed, return: async () => ({ done: true }) }) as unknown as Query,
  );
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    queryFactory,
    resolveBinary: async () => "/not-executed",
    runtimeSettings: { env: { CLAUDE_CONFIG_DIR: home } },
  });
  const session = await client.createSession({ provider: "claude", cwd: home });
  const internal = session as unknown as {
    ensureQuery(): Promise<Query>;
    claudeSessionId: string | null;
  };
  try {
    await claudeSetupTokenStore(home).write(token);
    await internal.ensureQuery();
    expect(queryFactory.mock.calls[0]![0].options.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(
      token.accessToken,
    );
    internal.claudeSessionId = "11111111-1111-4111-8111-111111111111";
    // The daemon's upgrade marks the directory, then the setup token is withdrawn.
    markClaudeAccountFullSignIn(home);
    await claudeSetupTokenStore(home).remove();
    await internal.ensureQuery();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(queryFactory).toHaveBeenCalledTimes(2);
    const upgraded = queryFactory.mock.calls[1]![0].options;
    expect(upgraded.resume).toBe(internal.claudeSessionId);
    expect(upgraded.env).toMatchObject({
      CLAUDE_CONFIG_DIR: home,
      VORTEO_CLAUDE_SIGN_IN: "full",
      CLAUDE_CODE_OAUTH_TOKEN: "",
    });
    expect(upgraded.env).not.toHaveProperty("CLAUDE_SECURESTORAGE_CONFIG_DIR");
    await internal.ensureQuery();
    expect(queryFactory).toHaveBeenCalledTimes(2);
  } finally {
    await session.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("managed daemons refuse environment-local Claude login before creating a process", async () => {
  vi.stubEnv("VORTEO_INSTALLATION_CLIENT_CONFIG", "/synthetic/installation-client.json");
  try {
    const client = new ClaudeAgentClient({
      logger: pino({ level: "silent" }),
      resolveBinary: async () => "/not-executed",
    });
    await expect(client.openAccountLoginSession()).rejects.toThrow(
      "installation subscription controls",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

const GATEWAY = "gateway-acme";
const GATEWAY_ADDRESS = "https://gw.example.test";
const GATEWAY_KEY = `sk-gateway-${"synthetic".repeat(4)}`;

function fakeQueries() {
  return vi.fn(
    (_input: ClaudeQueryInput) =>
      ({ close: vi.fn(), return: async () => ({ done: true }) }) as unknown as Query,
  );
}

test.each(["create", "resume"] as const)(
  "a gateway %s passes only the bound gateway credential to the native child",
  async (operation) => {
    const daemonHome = await mkdtemp(join(tmpdir(), "claude-gateway-child-"));
    const home = join(daemonHome, "gateway-accounts", GATEWAY);
    const keys = createHostKeyStore(daemonHome, { platform: "linux" });
    const queryFactory = fakeQueries();
    const client = new ClaudeAgentClient({
      logger: pino({ level: "silent" }),
      queryFactory,
      resolveBinary: async () => process.execPath,
      runtimeSettings: {
        env: { ANTHROPIC_BASE_URL: `${GATEWAY_ADDRESS}/v1`, CLAUDE_CONFIG_DIR: home },
      },
      gateway: {
        accountId: GATEWAY,
        keys,
        folder: home,
        keyFile: hostKeyFile(daemonHome, GATEWAY),
      },
    });
    const config = { provider: "claude" as const, cwd: daemonHome };
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const context = {
      env: {
        ANTHROPIC_API_KEY: "synthetic-subscription-key",
        AWS_BEARER_TOKEN_BEDROCK: "synthetic-cloud-key",
        ANTHROPIC_BASE_URL: "https://unused.example.test",
        KEEP_TEST_ENV: "present",
      },
    };
    try {
      await keys.save(GATEWAY, { address: `${GATEWAY_ADDRESS}/v1`, key: GATEWAY_KEY });
      const session =
        operation === "resume"
          ? await client.resumeSession({ provider: "claude", sessionId }, config, context)
          : await client.createSession(config, context);
      try {
        await (session as unknown as { ensureQuery(): Promise<Query> }).ensureQuery();
        const options = queryFactory.mock.calls[0]![0].options;
        expect(options.resume).toBe(operation === "resume" ? sessionId : undefined);
        const keyDigest = createHash("sha256").update(GATEWAY_KEY).digest("hex");
        // The key reaches Claude Code only through the pinned key helper, which names the key
        // file, never the key (live test, 11 December).
        expect(options.settings).toMatchObject({
          apiKeyHelper: expect.stringContaining(hostKeyFile(daemonHome, GATEWAY)!),
        });
        expect(JSON.stringify(options.settings)).not.toContain(GATEWAY_KEY);
        // Use the real spawn callback and a Node stand-in that only reports assertions.
        const child = options.spawnClaudeCodeProcess!({
          command: operation === "resume" ? "node" : process.execPath,
          args: [
            "-e",
            `const { createHash } = require("node:crypto");
            const env = process.env;
            process.stdout.write(JSON.stringify({
              endpoint: env.ANTHROPIC_BASE_URL === ${JSON.stringify(GATEWAY_ADDRESS)},
              tokenBlank: (env.ANTHROPIC_AUTH_TOKEN ?? "") === "",
              keyInNoVariable: Object.values(env).every((value) => createHash("sha256").update(value ?? "").digest("hex") !== ${JSON.stringify(keyDigest)}),
              accountFolder: env.CLAUDE_CONFIG_DIR === ${JSON.stringify(home)},
              subscriptionCredentialCleared: env.ANTHROPIC_API_KEY === "",
              cloudCredentialCleared: env.AWS_BEARER_TOKEN_BEDROCK === "",
              sdkCredentialCleared: env.CLAUDE_CODE_OAUTH_SYNTHETIC === "",
              ordinaryLaunchSetting: env.KEEP_TEST_ENV === "present",
            }));`,
          ],
          cwd: daemonHome,
          env: { ...options.env, CLAUDE_CODE_OAUTH_SYNTHETIC: "synthetic-sdk-key" },
          signal: new AbortController().signal,
        });
        const exit = new Promise<number | null>((resolve, reject) => {
          child.once("exit", resolve);
          child.once("error", reject);
        });
        const [reported, code] = await Promise.all([json(child.stdout), exit]);
        expect(code).toBe(0);
        expect(reported).toEqual({
          endpoint: true,
          tokenBlank: true,
          keyInNoVariable: true,
          accountFolder: true,
          subscriptionCredentialCleared: true,
          cloudCredentialCleared: true,
          sdkCredentialCleared: true,
          ordinaryLaunchSetting: true,
        });
      } finally {
        await session.close();
      }
    } finally {
      await client.shutdown();
      await rm(daemonHome, { recursive: true, force: true });
    }
  },
);

test("a gateway account launches with its own key, for its own address, and no other credential", async () => {
  const home = await mkdtemp(join(tmpdir(), "claude-gateway-"));
  const daemonHome = await mkdtemp(join(tmpdir(), "claude-gateway-daemon-"));
  const keys = createHostKeyStore(daemonHome, { platform: "linux" });
  await keys.save(GATEWAY, { address: GATEWAY_ADDRESS, key: GATEWAY_KEY });
  // A credential the daemon itself inherited is blanked too, not only the listed ones.
  vi.stubEnv("AWS_BEARER_TOKEN_BEDROCK", "aws-synthetic-inherited");
  const queryFactory = fakeQueries();
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    queryFactory,
    resolveBinary: async () => "/not-executed",
    runtimeSettings: {
      env: {
        ANTHROPIC_BASE_URL: `${GATEWAY_ADDRESS}/`,
        CLAUDE_CONFIG_DIR: home,
        ANTHROPIC_API_KEY: "sk-ant-api-synthetic-inherited",
      },
    },
    gateway: { accountId: GATEWAY, keys, folder: home, keyFile: hostKeyFile(daemonHome, GATEWAY) },
  });
  const session = await client.createSession({ provider: "claude", cwd: home });
  const internal = session as unknown as {
    ensureQuery(): Promise<Query>;
    usageSession(): { env: Record<string, string> } | null;
  };
  try {
    // A setup token in the account's folder never replaces the gateway.
    await claudeSetupTokenStore(home).write({
      version: 1,
      accessToken: `sk-ant-oat01-${"synthetic".repeat(8)}`,
      createdAt: 1,
    });
    await internal.ensureQuery();
    const options = queryFactory.mock.calls[0]![0].options;
    expect(options.env).toMatchObject({
      ANTHROPIC_BASE_URL: GATEWAY_ADDRESS,
      ANTHROPIC_AUTH_TOKEN: "",
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      CLAUDE_CONFIG_DIR: home,
      AWS_BEARER_TOKEN_BEDROCK: "",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
    // Claude Code's settings files apply over its environment; the flag settings, which rank
    // above them, pin the address and the blanks. The key never goes on the command line.
    expect(options.settings).toMatchObject({
      env: {
        ANTHROPIC_BASE_URL: GATEWAY_ADDRESS,
        ANTHROPIC_AUTH_TOKEN: "",
        ANTHROPIC_API_KEY: "",
        CLAUDE_CODE_OAUTH_TOKEN: "",
      },
      // The key reaches Claude Code only through this helper, which names the key file.
      apiKeyHelper: expect.stringContaining(hostKeyFile(daemonHome, GATEWAY)!),
    });
    expect(JSON.stringify(options.settings)).not.toContain(GATEWAY_KEY);
    // Nothing Anthropic-side applies to a gateway, so usage readers get nothing.
    expect(internal.usageSession()).toBeNull();
  } finally {
    await session.close();
    await rm(home, { recursive: true, force: true });
    await rm(daemonHome, { recursive: true, force: true });
  }
});

test("a gateway account does not start when its address changed or it shares a Claude folder", async () => {
  const home = await mkdtemp(join(tmpdir(), "claude-gateway-"));
  const daemonHome = await mkdtemp(join(tmpdir(), "claude-gateway-daemon-"));
  const keys = createHostKeyStore(daemonHome, { platform: "linux" });
  await keys.save(GATEWAY, { address: GATEWAY_ADDRESS, key: GATEWAY_KEY });
  try {
    for (const env of [
      { ANTHROPIC_BASE_URL: "https://other.example.test", CLAUDE_CONFIG_DIR: home },
      { ANTHROPIC_BASE_URL: GATEWAY_ADDRESS, CLAUDE_CONFIG_DIR: join(home, "another-account") },
      { ANTHROPIC_BASE_URL: GATEWAY_ADDRESS },
    ]) {
      const queryFactory = fakeQueries();
      const client = new ClaudeAgentClient({
        logger: pino({ level: "silent" }),
        queryFactory,
        resolveBinary: async () => "/not-executed",
        runtimeSettings: { env },
        gateway: {
          accountId: GATEWAY,
          keys,
          folder: home,
          keyFile: hostKeyFile(daemonHome, GATEWAY),
        },
      });
      const session = await client.createSession({ provider: "claude", cwd: home });
      try {
        await expect(
          (session as unknown as { ensureQuery(): Promise<Query> }).ensureQuery(),
        ).rejects.toThrow(/gateway/);
        expect(queryFactory).not.toHaveBeenCalled();
      } finally {
        await session.close();
      }
    }
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(daemonHome, { recursive: true, force: true });
  }
});

test("a gateway account has no Claude sign-in", async () => {
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    resolveBinary: async () => "/not-executed",
    runtimeSettings: { env: { ANTHROPIC_BASE_URL: GATEWAY_ADDRESS, CLAUDE_CONFIG_DIR: "/tmp/x" } },
    gateway: { accountId: GATEWAY },
  });
  await expect(client.openAccountLoginSession()).rejects.toThrow(/gateway/);
});

test("a gateway account on plain http to another machine does not start without the opt-in", async () => {
  const home = await mkdtemp(join(tmpdir(), "claude-gateway-"));
  const daemonHome = await mkdtemp(join(tmpdir(), "claude-gateway-daemon-"));
  const keys = createHostKeyStore(daemonHome, { platform: "linux" });
  await keys.save(GATEWAY, { address: "http://gw.example.test", key: GATEWAY_KEY });
  const queryFactory = fakeQueries();
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    queryFactory,
    resolveBinary: async () => "/not-executed",
    runtimeSettings: {
      env: { ANTHROPIC_BASE_URL: "http://gw.example.test", CLAUDE_CONFIG_DIR: home },
    },
    gateway: { accountId: GATEWAY, keys, folder: home, keyFile: hostKeyFile(daemonHome, GATEWAY) },
  });
  const session = await client.createSession({ provider: "claude", cwd: home });
  try {
    await expect(
      (session as unknown as { ensureQuery(): Promise<Query> }).ensureQuery(),
    ).rejects.toThrow(/plain http/);
    expect(queryFactory).not.toHaveBeenCalled();
  } finally {
    await session.close();
    await rm(home, { recursive: true, force: true });
    await rm(daemonHome, { recursive: true, force: true });
  }
});

test("a gateway account's availability, catalog and diagnostic start no Claude Code", async () => {
  const home = await mkdtemp(join(tmpdir(), "claude-gateway-"));
  const daemonHome = await mkdtemp(join(tmpdir(), "claude-gateway-daemon-"));
  const keys = createHostKeyStore(daemonHome, { platform: "linux" });
  await keys.save(GATEWAY, { address: GATEWAY_ADDRESS, key: GATEWAY_KEY });
  const discoverModels = vi.fn(async () => {
    throw new Error("discovery would start Claude Code at the gateway's address");
  });
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    discoverModels: discoverModels as never,
    resolveBinary: async () => "/not-executed",
    runtimeSettings: { env: { ANTHROPIC_BASE_URL: GATEWAY_ADDRESS, CLAUDE_CONFIG_DIR: home } },
    gateway: { accountId: GATEWAY, keys, folder: home, keyFile: hostKeyFile(daemonHome, GATEWAY) },
  });
  try {
    // Available is the key store's answer, not a Claude sign-in probe.
    expect(await client.isAvailable()).toBe(true);
    await expect(client.fetchCatalog({ scope: "global", force: true } as never)).rejects.toThrow(
      /gateway/i,
    );
    expect(discoverModels).not.toHaveBeenCalled();
    expect((await client.getDiagnostic()).diagnostic).toMatch(/gateway/i);
    await keys.remove(GATEWAY);
    expect(await client.isAvailable()).toBe(false);
  } finally {
    await client.shutdown();
    await rm(home, { recursive: true, force: true });
    await rm(daemonHome, { recursive: true, force: true });
  }
});
