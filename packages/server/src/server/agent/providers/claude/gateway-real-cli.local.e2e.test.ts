import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createHostKeyStore, hostKeyDirectory } from "../../../host-keys/host-key-store.js";
import { ClaudeAgentClient } from "./agent.js";

// Not a unit test: it starts the real Claude Code program. Nothing in CI or the release scripts
// runs it; run it by hand in packages/server with
// `VORTEO_REQUIRE_REAL_CLAUDE=1 npm run test:integration:local`. The real door: the real Claude Code program, launched by the daemon's
// own gateway path, against a loopback stand-in for the gateway. The key must reach the gateway,
// and the reply must come back into the thread. Every earlier gateway test used a stand-in
// program, which is how a launch that wiped its own key reached the owner.
const GATEWAY = "gateway-account-0d3f5a1e-6b7c-4d8e-9f00-112233445566";
const GATEWAY_KEY = `sk-gateway-real-cli-${"synthetic".repeat(3)}`;
// Credentials that must never reach the gateway instead of its key.
const HOSTILE = {
  inheritedApiKey: `inherited-api-key-${"synthetic"}`,
  inheritedOauth: `inherited-oauth-token-${"synthetic"}`,
  userSettingsToken: `user-settings-token-${"synthetic"}`,
  userSettingsHelper: `user-settings-helper-${"synthetic"}`,
  projectSettingsToken: `project-settings-token-${"synthetic"}`,
  projectSettingsHelper: `project-settings-helper-${"synthetic"}`,
};

interface SeenRequest {
  path: string;
  /** Which known credential the request carried, by name; never the value. */
  carried: string[];
  stream: boolean;
}

/** A gateway stand-in: answers Anthropic messages, records only which credential arrived. */
async function startGateway(): Promise<{
  address: string;
  seen: SeenRequest[];
  close(): Promise<void>;
}> {
  const seen: SeenRequest[] = [];
  const named: Record<string, string> = { gatewayKey: GATEWAY_KEY, ...HOSTILE };
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const presented = `${req.headers.authorization ?? ""} ${req.headers["x-api-key"] ?? ""}`;
      let parsed: { stream?: boolean; model?: string } = {};
      try {
        parsed = JSON.parse(body) as typeof parsed;
      } catch {
        parsed = {};
      }
      seen.push({
        path: req.url ?? "",
        carried: Object.entries(named)
          .filter(([, value]) => presented.includes(value))
          .map(([name]) => name),
        stream: parsed.stream === true,
      });
      const model = parsed.model ?? "stub-model";
      if (!req.url?.startsWith("/v1/messages")) {
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
        return;
      }
      if (parsed.stream !== true) {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            id: "msg_stub",
            type: "message",
            role: "assistant",
            model,
            content: [{ type: "text", text: "stub reply" }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 2 },
          }),
        );
        return;
      }
      const events: Array<[string, unknown]> = [
        [
          "message_start",
          {
            type: "message_start",
            message: {
              id: "msg_stub",
              type: "message",
              role: "assistant",
              model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          },
        ],
        [
          "content_block_start",
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        ],
        [
          "content_block_delta",
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "stub reply" },
          },
        ],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        [
          "message_delta",
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 2 },
          },
        ],
        ["message_stop", { type: "message_stop" }],
      ];
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      for (const [event, data] of events)
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const listening = server.address();
  if (!listening || typeof listening === "string") throw new Error("Expected a loopback listener");
  return {
    address: `http://127.0.0.1:${listening.port}`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * The Claude Code programs to drive, each with a model it may launch: the one on PATH (what the
 * daemon finds) with a Claude model, and the SDK's bundled one with a non-Claude gateway model id,
 * which no Claude Code version gate refuses (the bundled program may be older than Fable needs).
 */
function claudePrograms(): Array<[string, string, string]> {
  const programs: Array<[string, string, string]> = [];
  try {
    const onPath = execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
    if (onPath) programs.push(["claude on PATH", onPath, "claude-fable-5-2"]);
  } catch {
    // Not installed here.
  }
  try {
    const require = createRequire(import.meta.url);
    const bundled = path.join(
      path.dirname(
        require.resolve(
          `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`,
        ),
      ),
      "claude",
    );
    if (existsSync(bundled))
      programs.push(["the agent SDK's bundled Claude Code", bundled, "kimi-k3.1-pro"]);
  } catch {
    // No bundled program for this platform.
  }
  return programs;
}

/** A loopback proxy that records connections, for clients that honor the proxy variables. */
async function startRecordingProxy(): Promise<{
  url: string;
  connections: () => number;
  close(): Promise<void>;
}> {
  let count = 0;
  const server = createNetServer((socket) => {
    count += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback listener");
  return {
    url: `http://127.0.0.1:${address.port}`,
    connections: () => count,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let scratch: string;
let gateway: Awaited<ReturnType<typeof startGateway>>;
let proxy: Awaited<ReturnType<typeof startRecordingProxy>>;
beforeEach(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "claude-gateway-real-"));
  const tmp = path.join(scratch, "tmp");
  await fs.mkdir(tmp, { mode: 0o700 });
  vi.stubEnv("TMPDIR", tmp);
  vi.stubEnv("VORTEO_INSTALLATION_CLIENT_CONFIG", undefined);
  // The real program never sees the developer's home or XDG folders.
  for (const [name, folder] of [
    ["HOME", "home"],
    ["XDG_CONFIG_HOME", "xdg-config"],
    ["XDG_CACHE_HOME", "xdg-cache"],
    ["XDG_DATA_HOME", "xdg-data"],
    ["XDG_STATE_HOME", "xdg-state"],
  ] as const) {
    const target = path.join(scratch, folder);
    await fs.mkdir(target, { mode: 0o700 });
    vi.stubEnv(name, target);
  }
  // A client that honors the proxy variables sends anything bound off this machine here instead.
  proxy = await startRecordingProxy();
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"])
    vi.stubEnv(name, proxy.url);
  for (const name of ["NO_PROXY", "no_proxy"]) vi.stubEnv(name, "127.0.0.1,localhost");
  gateway = await startGateway();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await gateway.close();
  const offMachine = proxy.connections();
  await proxy.close();
  await fs.rm(scratch, { recursive: true, force: true });
  // No connections to the recording proxy.
  expect(offMachine).toBe(0);
});

async function gatewaySession(binary: string, model: string) {
  const daemonHome = path.join(scratch, "daemon");
  await fs.mkdir(daemonHome, { mode: 0o700 });
  const keys = createHostKeyStore(daemonHome, { platform: "linux" });
  await keys.save(GATEWAY, { address: gateway.address, key: GATEWAY_KEY });
  const folder = path.join(scratch, "gateway-accounts", GATEWAY);
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const cwd = path.join(scratch, "project");
  await fs.mkdir(cwd);
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    resolveBinary: async () => binary,
    runtimeSettings: { env: { ANTHROPIC_BASE_URL: gateway.address, CLAUDE_CONFIG_DIR: folder } },
    gateway: {
      accountId: GATEWAY,
      keys,
      folder,
      keyFile: path.join(hostKeyDirectory(daemonHome), `${GATEWAY}.json`),
    } as never,
  });
  const session = await client.createSession({
    provider: "claude",
    cwd,
    model,
  });
  return { session, folder, cwd };
}

const programs = claudePrograms();

// Review N2: set this when running the test by hand, so a machine without a Claude Code program
// fails instead of passing by skipping the only test that runs the real program.
test.runIf(process.env.VORTEO_REQUIRE_REAL_CLAUDE === "1")(
  "a real Claude Code program is available for the real-door gateway tests",
  () => {
    expect(programs.map(([label]) => label)).not.toEqual([]);
  },
);

describe.skipIf(programs.length === 0).each(programs)("%s", (_label, binary, model) => {
  test("a gateway thread's turn reaches the gateway with its key and the reply comes back", async () => {
    const { session } = await gatewaySession(binary, model);
    let result: Awaited<ReturnType<typeof session.run>> | undefined;
    let failure: unknown;
    try {
      result = await session.run("say hi");
    } catch (error) {
      failure = error;
    } finally {
      await session.close();
    }
    expect(failure ? String((failure as Error).message ?? failure) : null).toBeNull();
    expect(result?.finalText).toContain("stub reply");
    const messages = gateway.seen.filter((request) => request.path.startsWith("/v1/messages"));
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.every((request) => request.carried.includes("gatewayKey"))).toBe(true);
  }, 120_000);

  test("no inherited credential or settings file replaces the gateway key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", HOSTILE.inheritedApiKey);
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", HOSTILE.inheritedOauth);
    const { session, folder, cwd } = await gatewaySession(binary, model);
    // The account's own user settings, and the repository's project settings.
    await fs.writeFile(
      path.join(folder, "settings.json"),
      JSON.stringify({
        env: { ANTHROPIC_AUTH_TOKEN: HOSTILE.userSettingsToken },
        apiKeyHelper: `echo ${HOSTILE.userSettingsHelper}`,
      }),
    );
    await fs.mkdir(path.join(cwd, ".claude"));
    await fs.writeFile(
      path.join(cwd, ".claude", "settings.json"),
      JSON.stringify({
        env: { ANTHROPIC_AUTH_TOKEN: HOSTILE.projectSettingsToken },
        apiKeyHelper: `echo ${HOSTILE.projectSettingsHelper}`,
      }),
    );
    let failure: unknown;
    try {
      await session.run("say hi");
    } catch (error) {
      failure = error;
    } finally {
      await session.close();
    }
    expect(failure ? String((failure as Error).message ?? failure) : null).toBeNull();
    const messages = gateway.seen.filter((request) => request.path.startsWith("/v1/messages"));
    expect(messages.length).toBeGreaterThan(0);
    for (const request of gateway.seen) {
      expect(request.carried.filter((name) => name !== "gatewayKey")).toEqual([]);
    }
    expect(messages.every((request) => request.carried.includes("gatewayKey"))).toBe(true);
  }, 120_000);
});
