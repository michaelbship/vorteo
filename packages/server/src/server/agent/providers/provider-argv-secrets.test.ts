import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";

import type { ProviderOverride } from "@getpaseo/protocol/provider-config";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { AgentSession } from "../agent-sdk-types.js";
import { buildProviderRegistry } from "../provider-registry.js";

// A command line is readable by every account on the machine. The daemon's agent-tool token
// travels in each agent's MCP config, so no provider may put that config on its command line.
// Every built-in provider, and every ACP flavour, is launched here with its command replaced by
// a script that records its argv. A new built-in provider joins this test automatically.

const FAKE_TOKEN = "fake-agent-token-0c4f9b1d7e";
const root = mkdtempSync(path.join(tmpdir(), "paseo-argv-secrets-"));
const captureScript = path.join(root, "capture.mjs");
writeFileSync(
  captureScript,
  `import fs from "node:fs";
const [out, ...argv] = process.argv.slice(2);
fs.appendFileSync(out, JSON.stringify(argv) + "\\n");
if (argv.includes("--version") || argv.includes("-v")) {
  console.log("1.0.0");
  process.exit(0);
}
process.exit(1);
`,
);

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function capturePath(provider: string): string {
  return path.join(root, `${provider}.argv.jsonl`);
}

function captureCommand(provider: string): [string, ...string[]] {
  return [process.execPath, captureScript, capturePath(provider)];
}

const ACP_FLAVOURS = ["generic-acp-example", "cursor", "kimi", "kiro", "traecli"] as const;
const logger = createTestLogger();
const builtinIds = Object.keys(buildProviderRegistry(logger));
const overrides: Record<string, ProviderOverride> = {
  ...Object.fromEntries(
    builtinIds.map((id) => [id, { enabled: true, command: captureCommand(id) }]),
  ),
  ...Object.fromEntries(
    ACP_FLAVOURS.map((id) => [id, { extends: "acp", label: id, command: captureCommand(id) }]),
  ),
};
// Development-only providers run in-process and start no command.
const IN_PROCESS = new Set(["mock", "mock-slow"]);
const launched = [...builtinIds, ...ACP_FLAVOURS].filter((id) => !IN_PROCESS.has(id));

async function settle<T>(promise: Promise<T>, errors: string[], ms = 15_000): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    const settled = promise.catch((error: unknown) => {
      errors.push(error instanceof Error ? error.message : String(error));
      return null;
    });
    return await Promise.race([settled, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

test.each(launched)(
  "%s keeps the agent-tool token off its command line",
  async (provider) => {
    const registry = buildProviderRegistry(logger, { providerOverrides: overrides });
    const definition = registry[provider];
    expect(definition, `${provider} is in the registry`).toBeDefined();
    const client = definition!.createClient(logger);
    const cwd = mkdtempSync(path.join(root, `${provider}-cwd-`));
    const errors: string[] = [];
    const session: AgentSession | null = await settle(
      client.createSession({
        provider,
        cwd,
        mcpServers: {
          paseo: {
            type: "http",
            url: "http://127.0.0.1:6767/mcp/agents?callerAgentId=argv-test",
            headers: { Authorization: `Bearer ${FAKE_TOKEN}` },
          },
        },
      }),
      errors,
    );
    if (session) {
      // Several providers start their process only once the turn runs, so wait for it to end.
      const turnEnded = new Promise<void>((resolve) => {
        session.subscribe((event) => {
          if (event.type === "turn_failed") errors.push(event.error);
          if (["turn_completed", "turn_failed", "turn_canceled"].includes(event.type)) resolve();
        });
      });
      await settle(session.startTurn("hello"), errors);
      await settle(turnEnded, errors);
      await settle(session.close(), errors);
    }

    // The capture proves the launch path ran; without it the assertion below proves nothing.
    expect(
      existsSync(capturePath(provider)),
      `${provider} started its command; errors: ${errors.join(" | ")}`,
    ).toBe(true);
    const argvs = readFileSync(capturePath(provider), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    const leaking = argvs.flat().filter((arg) => arg.includes(FAKE_TOKEN));
    expect(leaking).toEqual([]);
  },
  60_000,
);
