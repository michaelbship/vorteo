import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { createHostKeyStore, hostKeyFile } from "../../../host-keys/host-key-store.js";
import type { AgentSession, AgentSessionConfig } from "../../agent-sdk-types.js";
import { streamSession } from "../test-utils/session-stream-adapter.js";
import { ClaudeAgentClient } from "./agent.js";
import { PROMPT_SNAPSHOT_ARG, PromptSnapshotArgProbe } from "./prompt-snapshot.js";
import type { ClaudeOptions, ClaudeQueryFactory } from "./query.js";
import type { ClaudeRewindSdk } from "./rewind.js";

const RULES_BEFORE = "Instructions from the day the thread was created.";
const RULES_NOW = "Instructions the daemon passes today.";

/**
 * Claude Code as measured on 2.1.330+: a thread's system prompt is recorded on its first request
 * and that record is sent on every later launch of the thread, whatever the launch passes,
 * unless the launch carries `--system-prompt-snapshot off`. A fork copies the record along with
 * the transcript.
 */
class RecordingClaudeCode implements ClaudeRewindSdk {
  readonly launches: ClaudeOptions[] = [];
  /** The instructions each launch runs on, in the order of the launches. */
  readonly ranOn: string[] = [];
  readonly sessionIds: string[] = [];
  readonly userMessageIds: string[] = [];
  private readonly recorded = new Map<string, string>();

  record(sessionId: string, instructions: string): void {
    this.recorded.set(sessionId, instructions);
  }

  async forkSession(sessionId: string): Promise<{ sessionId: string }> {
    const fork = `fork-of-${sessionId}`;
    const record = this.recorded.get(sessionId);
    if (record !== undefined) this.recorded.set(fork, record);
    return { sessionId: fork };
  }

  readonly queryFactory: ClaudeQueryFactory = ({ prompt, options }) => {
    this.launches.push(options);
    const sessionId = options.resume ?? options.sessionId ?? `session-${this.launches.length}`;
    this.sessionIds.push(sessionId);
    this.ranOn.push(this.instructionsFor(sessionId, options));
    const userMessageIds = this.userMessageIds;
    const messages = (async function* () {
      if (typeof prompt === "string") throw new Error("Expected streaming input");
      let turn = 0;
      for await (const sent of prompt) {
        turn += 1;
        const userMessageId = String(sent.uuid);
        userMessageIds.push(userMessageId);
        if (turn === 1) {
          yield {
            type: "system",
            subtype: "init",
            session_id: sessionId,
            permissionMode: "default",
            model: "claude-sonnet-4-6",
          };
        }
        yield {
          type: "user",
          uuid: userMessageId,
          session_id: sessionId,
          message: { role: "user", content: [{ type: "text", text: "prompt" }] },
        };
        const replyId = `reply-${sessionId}-${turn}`;
        yield {
          type: "assistant",
          uuid: replyId,
          session_id: sessionId,
          message: { id: replyId, role: "assistant", content: [{ type: "text", text: "ok" }] },
        };
        yield {
          type: "result",
          subtype: "success",
          uuid: `result-${sessionId}-${turn}`,
          session_id: sessionId,
          duration_ms: 1,
          duration_api_ms: 1,
          is_error: false,
          num_turns: 1,
          result: "",
          total_cost_usd: 0,
          usage: { input_tokens: 1, cache_read_input_tokens: 0, output_tokens: 1 },
          permission_denials: [],
        };
      }
    })();
    return Object.assign(messages, {
      close: () => {
        void messages.return();
      },
      interrupt: async () => undefined,
      setModel: async () => undefined,
      setPermissionMode: async () => undefined,
      supportedModels: async () => [],
      supportedCommands: async () => [],
      rewindFiles: async () => ({ canRewind: true }),
    }) as ReturnType<ClaudeQueryFactory>;
  };

  private instructionsFor(sessionId: string, options: ClaudeOptions): string {
    const passed = passedInstructions(options.systemPrompt);
    if (options.extraArgs?.[PROMPT_SNAPSHOT_ARG] === "off") return passed;
    const recorded = this.recorded.get(sessionId);
    if (recorded !== undefined) return recorded;
    this.recorded.set(sessionId, passed);
    return passed;
  }
}

function passedInstructions(systemPrompt: ClaudeOptions["systemPrompt"]): string {
  if (typeof systemPrompt === "string") return systemPrompt;
  if (systemPrompt && !Array.isArray(systemPrompt) && systemPrompt.type === "preset") {
    return systemPrompt.append ?? "";
  }
  return "";
}

function clientFor(
  claude: RecordingClaudeCode,
  acceptsArg = true,
  extra: Partial<ConstructorParameters<typeof ClaudeAgentClient>[0]> = {},
): ClaudeAgentClient {
  return new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory: claude.queryFactory,
    rewindSdk: claude,
    resolveBinary: async () => "/test/claude/bin",
    binaryAcceptsPromptSnapshotArg: async () => acceptsArg,
    ...extra,
  });
}

async function runTurn(session: AgentSession): Promise<void> {
  for await (const _ of streamSession(session, "Check Oak St cabinet measurements.")) {
    // drain to the terminal event
  }
}

interface LaunchPath {
  name: string;
  /** Starts Claude Code this way; returns the session to close. */
  launch(claude: RecordingClaudeCode, cwd: string): Promise<AgentSession>;
  launches: number;
  runsOn: string;
}

function threadConfig(cwd: string, extra: Partial<AgentSessionConfig> = {}): AgentSessionConfig {
  return { provider: "claude", cwd, daemonAppendSystemPrompt: RULES_NOW, ...extra };
}

async function newThread(
  claude: RecordingClaudeCode,
  cwd: string,
  extra?: Partial<AgentSessionConfig>,
): Promise<AgentSession> {
  const session = await clientFor(claude).createSession(threadConfig(cwd, extra));
  await runTurn(session);
  return session;
}

/** Every way the daemon starts Claude Code for a thread. Each must turn the prompt record off. */
const LAUNCH_PATHS: LaunchPath[] = [
  {
    name: "a new thread",
    launch: (claude, cwd) => newThread(claude, cwd),
    launches: 1,
    runsOn: RULES_NOW,
  },
  {
    name: "a thread resumed after a restart, a reload, an account move, or a cross-folder Space move",
    async launch(claude, cwd) {
      claude.record("recorded-thread", RULES_BEFORE);
      const session = await clientFor(claude).resumeSession(
        { provider: "claude", sessionId: "recorded-thread" },
        threadConfig(cwd),
        { env: { CLAUDE_CONFIG_DIR: path.join(cwd, "other-account") } },
      );
      await runTurn(session);
      return session;
    },
    launches: 1,
    runsOn: RULES_NOW,
  },
  {
    name: "a LiteLLM gateway account thread resumed with updated instructions",
    async launch(claude, cwd) {
      const accountId = "gateway-account-redwood";
      const daemonHome = path.join(cwd, "daemon-home");
      const gatewayFolder = path.join(cwd, "gateway-account");
      mkdirSync(daemonHome, { recursive: true });
      mkdirSync(gatewayFolder, { recursive: true });
      const address = "http://127.0.0.1:4000";
      const keys = createHostKeyStore(daemonHome);
      await keys.save(accountId, { address, key: "synthetic-gateway-key-0001" });
      claude.record("gateway-recorded-thread", RULES_BEFORE);
      const session = await clientFor(claude, true, {
        runtimeSettings: {
          env: {
            CLAUDE_CONFIG_DIR: gatewayFolder,
            ANTHROPIC_BASE_URL: address,
          },
        },
        gateway: {
          accountId,
          keys,
          folder: gatewayFolder,
          keyFile: hostKeyFile(daemonHome, accountId),
        },
      }).resumeSession(
        { provider: "claude", sessionId: "gateway-recorded-thread" },
        threadConfig(cwd),
      );
      await runTurn(session);
      return session;
    },
    launches: 1,
    runsOn: RULES_NOW,
  },
  {
    name: "an imported thread",
    async launch(claude, cwd) {
      claude.record("imported-thread", "Instructions another program recorded.");
      const imported = await clientFor(claude).importSession(
        { providerHandleId: "imported-thread", cwd },
        { config: threadConfig(cwd), storedConfig: threadConfig(cwd) },
      );
      await runTurn(imported.session);
      return imported.session;
    },
    launches: 1,
    runsOn: RULES_NOW,
  },
  {
    name: "a fork made by rewinding",
    async launch(claude, cwd) {
      const session = await newThread(claude, cwd);
      await runTurn(session);
      claude.record(claude.sessionIds[0] ?? "", RULES_BEFORE);
      await session.revertConversation?.({ messageId: claude.userMessageIds[1] ?? "" });
      await runTurn(session);
      return session;
    },
    launches: 2,
    runsOn: RULES_NOW,
  },
  {
    name: "a fresh conversation after rewinding to the first message",
    async launch(claude, cwd) {
      const session = await newThread(claude, cwd);
      await session.revertConversation?.({ messageId: claude.userMessageIds[0] ?? "" });
      await runTurn(session);
      return session;
    },
    launches: 2,
    runsOn: RULES_NOW,
  },
  {
    name: "a thread without tools (Chat only)",
    launch: (claude, cwd) => newThread(claude, cwd, { toolAccess: "none" }),
    launches: 1,
    runsOn: RULES_NOW,
  },
  {
    name: "a helper thread the daemon starts for itself",
    launch: (claude, cwd) => newThread(claude, cwd, { internal: true }),
    launches: 1,
    runsOn: RULES_NOW,
  },
  {
    name: "a daemon call without tools, such as naming a thread",
    launch: (claude, cwd) =>
      newThread(claude, cwd, {
        internal: true,
        toolAccess: "none",
        systemPrompt: "Name this thread.",
        daemonAppendSystemPrompt: undefined,
      }),
    launches: 1,
    runsOn: "Name this thread.",
  },
  {
    name: "the Factory Reviewer",
    launch: (claude, cwd) =>
      newThread(claude, cwd, {
        modeId: "plan",
        factoryReviewHead: commitFieldNotes(cwd),
        daemonAppendSystemPrompt: "Review this change.",
      }),
    launches: 1,
    runsOn: "Review this change.",
  },
];

function commitFieldNotes(cwd: string): string {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Invented Reviewer", "-c", "user.email=reviewer@example.invalid", ...args],
      {
        cwd,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null" },
      },
    ).trim();
  git("init", "--quiet");
  writeFileSync(path.join(cwd, "notes.md"), "Oak St remodel framing notes.\n");
  git("add", "notes.md");
  git("commit", "--quiet", "--message", "Add field notes");
  git("checkout", "--quiet", "--detach");
  return git("rev-parse", "HEAD");
}

describe("Claude Code's prompt record", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = realpathSync(mkdtempSync(path.join(tmpdir(), "paseo-claude-prompt-snapshot-")));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  test.each(LAUNCH_PATHS)(
    "$name runs on the instructions its launch passes",
    async ({ launch, launches, runsOn }) => {
      const claude = new RecordingClaudeCode();
      const session = await launch(claude, cwd);
      await session.close();

      expect(claude.ranOn.at(-1)).toBe(runsOn);
      expect(claude.launches.map((options) => options.extraArgs?.[PROMPT_SNAPSHOT_ARG])).toEqual(
        Array.from({ length: launches }, () => "off"),
      );
    },
  );

  test("a Claude Code that does not know the argument launches as before", async () => {
    const claude = new RecordingClaudeCode();
    const session = await clientFor(claude, false).createSession(threadConfig(cwd));
    await runTurn(session);
    await session.close();

    expect(claude.launches).toHaveLength(1);
    expect(claude.launches[0]?.extraArgs).toBeUndefined();
  });

  test("the user's own launch argument decides instead", async () => {
    const claude = new RecordingClaudeCode();
    const session = await clientFor(claude).createSession(
      threadConfig(cwd, { providerOptions: { extraArgs: { [PROMPT_SNAPSHOT_ARG]: "on" } } }),
    );
    await runTurn(session);
    await session.close();

    expect(claude.launches[0]?.extraArgs).toEqual({ [PROMPT_SNAPSHOT_ARG]: "on" });
  });
});

describe.skipIf(process.platform === "win32")("asking a Claude Code for the argument", () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "paseo-claude-help-"));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  /** A stand-in executable that counts how often it was started, then runs `body`. */
  function program(name: string, body: string): { executable: string; starts(): number } {
    const executable = path.join(folder, name);
    const counter = path.join(folder, `${name}.starts`);
    writeFileSync(counter, "");
    writeFileSync(executable, `#!/bin/sh\nprintf x >> '${counter}'\n${body}\n`);
    chmodSync(executable, 0o755);
    return { executable, starts: () => readFileSync(counter, "utf8").length };
  }

  test.each([
    ["lists it", "echo '  --system-prompt-snapshot <on|off>  Record the system prompt'", true],
    ["does not list it", "echo '  --append-system-prompt <prompt>  Add text'", false],
    // Only the exact option counts, not a longer one that starts with it.
    [
      "lists only a longer option",
      "echo '  --system-prompt-snapshot-format <json>  Format'",
      false,
    ],
    ["lists it with an equals sign", "echo '  --system-prompt-snapshot=<on|off>  Record'", true],
    ["lists it at the end of a line", "echo '  --system-prompt-snapshot'", true],
    ["fails", "echo '  --system-prompt-snapshot <on|off>'; exit 3", false],
    ["does not answer in time", "exec sleep 30", false],
  ])("an executable whose help %s", async (_name, body, accepted) => {
    const { executable } = program("claude", body);
    // Only the silent executable needs a short limit; the others answer within the default.
    const timeoutMs = body.startsWith("exec sleep") ? 300 : undefined;

    await expect(new PromptSnapshotArgProbe().accepts(executable, { timeoutMs })).resolves.toBe(
      accepted,
    );
  });

  test("a missing executable is not started and does not accept it", async () => {
    await expect(new PromptSnapshotArgProbe().accepts(path.join(folder, "absent"))).resolves.toBe(
      false,
    );
  });

  test("launches share one answer until the executable file changes", async () => {
    const claude = program("claude", "echo '  --append-system-prompt <prompt>'");
    const probe = new PromptSnapshotArgProbe();

    const together = await Promise.all([
      probe.accepts(claude.executable),
      probe.accepts(claude.executable),
    ]);
    await probe.accepts(claude.executable);
    expect(together).toEqual([false, false]);
    expect(claude.starts()).toBe(1);

    program("claude", "echo '  --system-prompt-snapshot <on|off>  Record the system prompt'");
    await expect(probe.accepts(claude.executable)).resolves.toBe(true);
  });
});
