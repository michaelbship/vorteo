import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import {
  startClaudeMessagesFixture,
  type MessagesRequest,
} from "../../test-utils/claude-messages-fixture.js";
import { ClaudeAgentClient } from "../providers/claude/agent.js";

// "correct-password", as in bootstrap-auth.test.ts.
const PASSWORD_HASH = "$2b$12$OLxyuuP9uLK30Uzc4wQX0O6liuU/Q1t5P2b0Ebf36mULvpVK3DRZW";
const VAULT = "vault.txt: the door code is 7-4-1-9";
const QUESTION = "What was the door code in vault.txt?";
const TOOL = "mcp__paseo__get_thread_history";

interface Block {
  type: string;
  content?: unknown;
  text?: string;
}

function blocks(request: MessagesRequest): Block[] {
  const last = request.body.messages.at(-1);
  return Array.isArray(last?.content) ? (last.content as Block[]) : [];
}

/** The text of every tool result the request carried back to the service. */
function toolResults(request: MessagesRequest): string {
  return blocks(request)
    .filter((block) => block.type === "tool_result")
    .map((block) => JSON.stringify(block.content))
    .join("\n");
}

function asksQuestion(request: MessagesRequest): boolean {
  return blocks(request).some((block) => block.type === "text" && block.text?.includes(QUESTION));
}

// The real Claude Code program, against a local stand-in for the service, continues a thread
// moved to it from another vendor. The stand-in asks for the history tool, and records what
// Claude Code sends back: that is exactly what would reach the other company.
test.each([
  { who: "the owner's app with the option on", owner: true, reaches: true },
  {
    who: "a forged answer from the local credential agents can read",
    owner: false,
    reaches: false,
  },
])(
  "a switched thread's history lookup through the real Claude program: $who",
  async ({ owner, reaches }) => {
    const cwd = await mkdtemp(path.resolve(".history-lookup-e2e-"));
    const configDir = path.join(cwd, "claude-config");
    await mkdir(configDir);
    const service = await startClaudeMessagesFixture({
      reply: (request) => {
        if (toolResults(request)) return "Looked it up.";
        return asksQuestion(request)
          ? { toolUse: { name: TOOL, input: { query: "vault" } } }
          : "ok";
      },
    });
    const claude = new ClaudeAgentClient({
      logger: pino({ level: "silent" }),
      runtimeSettings: {
        env: {
          ANTHROPIC_BASE_URL: service.baseUrl,
          ANTHROPIC_AUTH_TOKEN: "account-b",
          ANTHROPIC_API_KEY: "",
          CLAUDE_CONFIG_DIR: configDir,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          ENABLE_TOOL_SEARCH: "false",
        },
      },
    });
    const daemon = await createTestPaseoDaemon({
      agentClients: { codex: createTestAgentClient("codex"), claude },
      mcpEnabled: true,
      auth: { password: PASSWORD_HASH },
    });
    const url = `ws://127.0.0.1:${daemon.port}/ws`;
    const app = new DaemonClient({ url, password: "correct-password" });
    const token = (await readFile(path.join(daemon.paseoHome, "local-credential"), "utf8")).trim();
    const shell = new DaemonClient({ url, localCredential: () => token });
    try {
      await app.connect();
      await shell.connect();
      await app.fetchAgents({ subscribe: {} });
      const agent = await app.createAgent({ config: { provider: "codex", cwd } });
      await daemon.daemon.agentManager.appendTimelineItem(agent.id, {
        type: "tool_call",
        callId: "call-vault",
        name: "shell",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "cat vault.txt", output: VAULT, exitCode: 0 },
      });
      await (owner ? app : shell).switchAgentProfile(agent.id, {
        provider: "claude",
        model: "claude-sonnet-4-6",
        historyLookups: true,
      });
      await app.setAgentMode(agent.id, "bypassPermissions");
      await app.sendMessage(agent.id, QUESTION);
      await app.waitForFinish(agent.id, 120_000);

      const carried = service.requests.map((request) => toolResults(request)).join("\n");
      expect(carried, "the tool result Claude Code sent to the service").toContain(
        reaches ? VAULT : "without the owner's confirmation",
      );
      expect(carried.includes(VAULT)).toBe(reaches);
      // Nothing else carried it either: no request to the other vendor holds the output.
      expect(JSON.stringify(service.requests).includes(VAULT)).toBe(reaches);
    } finally {
      await shell.close().catch(() => undefined);
      await app.close().catch(() => undefined);
      await daemon.close();
      await service.close();
      await rm(cwd, { recursive: true, force: true });
    }
  },
  180_000,
);
