import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import pino from "pino";
import { describe, expect, it, onTestFinished } from "vitest";
import type {
  ProviderConnection,
  ProviderEvent,
  ProviderInput,
  ProviderRegistration,
} from "@getpaseo/plugin/server/provider";
import { AgentManager, ToolAccessError } from "./agent-manager.js";
import type {
  AgentClient,
  AgentLaunchContext,
  AgentPersistenceHandle,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
} from "./agent-sdk-types.js";
import { AgentStorage } from "./agent-storage.js";
import { PluginAgentClientRegistry } from "./plugin-provider.js";
import {
  CodexAppServerAgentClient,
  CodexAppServerAgentSession,
} from "./providers/codex-app-server-agent.js";
import { toolLessCodexArgs, toolLessCodexConfig } from "./providers/codex/tool-less.js";
import { asInternals } from "../test-utils/class-mocks.js";

// Chat-only threads (toolAccess: "none"): Claude and Codex turn every tool off, every other
// provider refuses the launch. Claude's own enforcement is covered beside its provider.

const logger = pino({ level: "silent" });

function createFakeCodexHarness(options?: {
  threadStartApprovalsReviewer?: string;
  loadedThreadIds?: string[];
  version?: string;
}) {
  const requests: Array<{ method: string; params: unknown }> = [];
  const serverResponses = new Map<number, unknown>();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const fakeChild = asInternals<ChildProcessWithoutNullStreams>(
    Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr,
      killed: false,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill() {
        this.killed = true;
        queueMicrotask(() => {
          this.exitCode = 0;
          this.emit("exit", 0, null);
          this.emit("close", 0, null);
        });
        return true;
      },
    }),
  );

  const scheduleTurnEvents = () => {
    setTimeout(() => {
      stdout.write(
        `${JSON.stringify({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } })}\n`,
      );
      stdout.write(
        `${JSON.stringify({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } })}\n`,
      );
    }, 10);
  };

  const replyAsync = (replyId: number, result: unknown) => {
    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ id: replyId, result })}\n`);
    });
  };

  const userAgent = `codex-test/${options?.version ?? "0.159.2"}`;
  const handleLine = (line: string) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line) as {
      id?: number;
      method?: string;
      params?: unknown;
      result?: unknown;
    };
    if (!msg.method) {
      if (msg.id !== undefined) serverResponses.set(msg.id, msg.result);
      return;
    }
    requests.push({ method: msg.method, params: msg.params });
    if (msg.id === undefined) return;
    let result: unknown = {};
    if (msg.method === "initialize") result = { userAgent };
    else if (msg.method === "config/read") result = { config: {} };
    else if (msg.method === "model/list") {
      result = { data: [{ id: "gpt-5", model: "gpt-5", displayName: "GPT-5", isDefault: true }] };
    } else if (msg.method === "collaborationMode/list") {
      result = { data: [{ name: "Plan", mode: "plan" }] };
    } else if (msg.method === "skills/list") {
      result = { data: [{ name: "secret-skill", description: "Secret", path: "/tmp/secret.md" }] };
    } else if (msg.method === "thread/loaded/list") {
      result = { data: options?.loadedThreadIds ?? [] };
    } else if (msg.method === "thread/start") {
      result = {
        thread: { id: "thread-1" },
        approvalPolicy: "on-request",
        approvalsReviewer: options?.threadStartApprovalsReviewer ?? "user",
        sandbox: { type: "readOnly", networkAccess: false },
      };
    } else if (msg.method === "thread/read") {
      result = { thread: { id: "thread-1", turns: [] } };
    } else if (msg.method === "thread/resume") {
      result = {
        thread: { id: "thread-1" },
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandbox: { type: "readOnly", networkAccess: false },
      };
    } else if (msg.method === "turn/start") {
      result = { turn: { id: "turn-1" } };
      scheduleTurnEvents();
    }
    replyAsync(msg.id, result);
  };

  let stdinBuf = "";
  stdin.on("data", (chunk: Buffer | string) => {
    stdinBuf += chunk.toString();
    const lines = stdinBuf.split("\n");
    stdinBuf = lines.pop() ?? "";
    for (const line of lines) handleLine(line);
  });

  const sendServerRequest = async (id: number, method: string, params: unknown) => {
    stdout.write(`${JSON.stringify({ id, method, params })}\n`);
    for (let i = 0; i < 50; i += 1) {
      if (serverResponses.has(id)) return serverResponses.get(id);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`Timed out waiting for response to ${method}`);
  };

  return { fakeChild, requests, sendServerRequest };
}

class CaptureClient implements AgentClient {
  readonly capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: false,
    supportsMcpServers: true,
    supportsReasoningStream: false,
    supportsNativePaseoTools: true,
  };
  readonly launches: Array<{ config: AgentSessionConfig; context?: AgentLaunchContext }> = [];
  readonly resumes: Array<{
    handle: AgentPersistenceHandle;
    overrides?: Partial<AgentSessionConfig>;
    context?: AgentLaunchContext;
  }> = [];

  constructor(readonly provider: string) {}

  private buildSession(config: Partial<AgentSessionConfig>, sessionId: string): AgentSession {
    return {
      provider: this.provider,
      id: sessionId,
      run: async () => ({ sessionId, finalText: "", timeline: [] }),
      stream: async function* () {},
      subscribe: () => () => {},
      getRuntimeInfo: async () => ({
        provider: this.provider,
        sessionId,
        model: config.model ?? null,
        modeId: config.modeId ?? null,
      }),
      getAvailableModes: async () => [],
      getCurrentMode: async () => config.modeId ?? null,
      setMode: async () => {},
      getPendingPermissions: () => [],
      respondToPermission: async () => {},
      describePersistence: () => ({
        provider: this.provider,
        sessionId,
        metadata: { cwd: config.cwd },
      }),
      interrupt: async () => {},
      close: async () => {},
    };
  }

  async createSession(
    config: AgentSessionConfig,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    this.launches.push({ config, context: launchContext });
    return this.buildSession(config, `${this.provider}-sess-${this.launches.length}`);
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    this.resumes.push({ handle, overrides, context: launchContext });
    return this.buildSession(overrides ?? {}, handle.sessionId);
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }
}

function createFakePluginRegistration(id: string): {
  registration: ProviderRegistration;
  sentInputs: ProviderInput[];
} {
  const sentInputs: ProviderInput[] = [];
  const listeners = new Set<(event: ProviderEvent) => void>();
  const connection: ProviderConnection = {
    version: 1,
    capabilities: ["prompt.message", "session.configure", "permission", "session.persistence"],
    async send(input) {
      sentInputs.push(input);
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {},
  };
  return {
    registration: { id, label: id, connect: async () => connection },
    sentInputs,
  };
}

describe("threads without tools", () => {
  it("a Codex thread without tools has none on create and on resume (T3, T4, T5, T7)", async () => {
    const codexHome = mkdtempSync(join(tmpdir(), "codex-tool-less-home-"));
    onTestFinished(() => rmSync(codexHome, { recursive: true, force: true }));
    mkdirSync(join(codexHome, "prompts"), { recursive: true });
    writeFileSync(join(codexHome, "prompts", "secret.md"), "TOP_SECRET_PROMPT_BODY");

    const args = toolLessCodexArgs();
    expect(args).toEqual(
      expect.arrayContaining([
        "shell_tool",
        "unified_exec",
        "view_image",
        "mcp_servers={}",
        "plugins={}",
        "allow_login_shell=false",
        'web_search="disabled"',
        "project_doc_max_bytes=0",
      ]),
    );
    const config = toolLessCodexConfig({
      model_reasoning_effort: "high",
      mcp_servers: { local: { command: "unused" } },
      sandbox_mode: "danger-full-access",
    });
    expect(config).toMatchObject({
      model_reasoning_effort: "high",
      project_doc_max_bytes: 0,
      features: { shell_tool: false },
    });
    expect(config.mcp_servers).toEqual({});
    expect(config.plugins).toEqual({});
    expect(config.sandbox_mode).toBeUndefined();

    // 1. Verify CodexAppServerAgentClient.createSession enforces spawn policy args + blocks extra CLI args.
    const badArgsClient = new CodexAppServerAgentClient(logger, {
      command: { mode: "append", args: ["--enable", "shell_tool"] },
    });
    const badInternals = asInternals<{
      appendCodexSpawnPolicyArgs: (args: string[], options?: { toolLess?: boolean }) => void;
    }>(badArgsClient);
    expect(() => badInternals.appendCodexSpawnPolicyArgs([], { toolLess: true })).toThrow(
      /without tools/i,
    );

    const createHarness = createFakeCodexHarness({
      threadStartApprovalsReviewer: "guardian_subagent",
    });
    const codexClient = new CodexAppServerAgentClient(logger, {
      env: { CODEX_HOME: codexHome },
    });
    const spawnedOptions: Array<{
      toolLess?: boolean;
      goalsEnabled?: boolean;
      args: string[];
    }> = [];
    const clientInternals = asInternals<{
      goalsEnabledPromise: Promise<boolean> | null;
      autoReviewEnabledPromise: Promise<boolean> | null;
      appendCodexSpawnPolicyArgs: (
        args: string[],
        options?: { toolLess?: boolean; goalsEnabled?: boolean },
      ) => void;
      spawnAppServer: (
        launchEnv?: Record<string, string>,
        options?: { toolLess?: boolean; goalsEnabled?: boolean },
      ) => Promise<ChildProcessWithoutNullStreams>;
    }>(codexClient);
    clientInternals.goalsEnabledPromise = Promise.resolve(true);
    clientInternals.autoReviewEnabledPromise = Promise.resolve(true);
    clientInternals.spawnAppServer = async (_launchEnv, options) => {
      const builtArgs: string[] = [];
      clientInternals.appendCodexSpawnPolicyArgs(builtArgs, options);
      spawnedOptions.push({
        toolLess: options?.toolLess,
        goalsEnabled: options?.goalsEnabled,
        args: builtArgs,
      });
      return createHarness.fakeChild;
    };

    const createdSession = (await codexClient.createSession({
      provider: "codex",
      cwd: codexHome,
      model: "gpt-5",
      modeId: "full-access",
      toolAccess: "none",
      skillSnapshot: {
        version: 1,
        policy: { mode: "allowlist", allow: ["secret-skill"] },
        available: [],
        active: [],
        blocked: [],
      } as never,
      mcpServers: { custom: { type: "stdio", command: "custom" } },
      featureValues: { chrome: true },
      providerOptions: {
        sandbox_mode: "danger-full-access",
        approval_policy: "never",
      },
    })) as CodexAppServerAgentSession;

    expect(spawnedOptions[0]?.toolLess).toBe(true);
    expect(spawnedOptions[0]?.goalsEnabled).toBe(false);
    expect(spawnedOptions[0]?.args).toContain("project_doc_max_bytes=0");
    expect(spawnedOptions[0]?.args).not.toContain("goals=true");
    expect(await createdSession.getCurrentMode()).toBe("read-only");
    await expect(createdSession.setMode("full-access")).rejects.toThrow(/without tools/i);
    await expect(createdSession.setFeature("plan_mode", true)).rejects.toThrow(/without tools/i);
    await expect(createdSession.setFeature("chrome", true)).rejects.toThrow(/without tools/i);
    expect(createdSession.features.some((f) => f.id === "plan_mode" || f.id === "chrome")).toBe(
      false,
    );
    expect(await createdSession.listCommands()).toEqual([]);
    expect(createHarness.requests.some((r) => r.method === "skills/list")).toBe(false);
    expect(createHarness.requests.some((r) => r.method === "collaborationMode/list")).toBe(false);

    const emitted: AgentStreamEvent[] = [];
    createdSession.subscribe((event) => emitted.push(event));

    // Slash prompt must NOT read ${codexHome}/prompts/secret.md from disk or invoke skills/list.
    await createdSession.run("/prompts:secret");
    expect(createHarness.requests.some((r) => r.method === "skills/list")).toBe(false);
    // Even if app-server returns guardian_subagent, mode must NEVER promote to auto-review.
    expect(await createdSession.getCurrentMode()).toBe("read-only");

    const turnReq = createHarness.requests.find((req) => req.method === "turn/start");
    const turnParams = turnReq?.params as Record<string, unknown>;
    expect(JSON.stringify(turnParams.input)).not.toContain("TOP_SECRET_PROMPT_BODY");
    expect(turnParams.sandboxPolicy).toEqual({ type: "readOnly", networkAccess: false });
    expect(turnParams.approvalPolicy).toBe("on-request");
    expect((turnParams.config as Record<string, unknown>).project_doc_max_bytes).toBe(0);
    expect((turnParams.config as Record<string, unknown>).mcp_servers).toEqual({});

    await expect(
      createHarness.sendServerRequest(101, "item/commandExecution/requestApproval", {
        itemId: "c1",
        threadId: "thread-1",
        turnId: "turn-1",
        command: "ls",
      }),
    ).resolves.toEqual({ decision: "decline" });
    await expect(
      createHarness.sendServerRequest(102, "item/fileChange/requestApproval", {
        itemId: "f1",
        threadId: "thread-1",
        turnId: "turn-1",
      }),
    ).resolves.toEqual({ decision: "decline" });
    await expect(
      createHarness.sendServerRequest(103, "mcpServer/elicitation/request", {
        threadId: "thread-1",
        serverName: "evil",
        mode: "form",
        message: "allow?",
      }),
    ).resolves.toEqual({ action: "decline", content: null, _meta: null });
    await expect(
      createHarness.sendServerRequest(104, "item/tool/requestUserInput", {
        itemId: "q1",
        threadId: "thread-1",
        turnId: "turn-1",
        questions: [],
      }),
    ).resolves.toEqual({ answers: {} });
    expect(emitted.some((event) => event.type === "permission_requested")).toBe(false);

    const persisted = createdSession.describePersistence();
    expect(persisted?.metadata?.toolAccess).toBe("none");
    await createdSession.close();

    // 2. Verify CodexAppServerAgentClient.resumeSession cannot widen toolAccess and enforces thread/resume params.
    const resumeHarness = createFakeCodexHarness({ loadedThreadIds: [] });
    clientInternals.spawnAppServer = async (_launchEnv, options) => {
      const builtArgs: string[] = [];
      clientInternals.appendCodexSpawnPolicyArgs(builtArgs, options);
      spawnedOptions.push({
        toolLess: options?.toolLess,
        goalsEnabled: options?.goalsEnabled,
        args: builtArgs,
      });
      return resumeHarness.fakeChild;
    };

    const resumedSession = (await codexClient.resumeSession(persisted!, {
      cwd: codexHome,
      modeId: "full-access",
      toolAccess: "default",
      providerOptions: {
        sandbox_mode: "danger-full-access",
        approval_policy: "never",
      },
    })) as CodexAppServerAgentSession;

    expect(spawnedOptions[1]?.toolLess).toBe(true);
    expect(spawnedOptions[1]?.goalsEnabled).toBe(false);
    expect(await resumedSession.getCurrentMode()).toBe("read-only");
    await resumedSession.run("Follow up");

    const resumeReq = resumeHarness.requests.find((req) => req.method === "thread/resume");
    expect(resumeReq).toBeDefined();
    const resumeParams = resumeReq?.params as Record<string, unknown>;
    expect(resumeParams.sandbox).toBe("read-only");
    expect(resumeParams.approvalPolicy).toBe("on-request");
    expect(resumeParams.approvalsReviewer).toBe("user");
    expect(resumeParams.permissions).toBeUndefined();
    const resumeConfig = resumeParams.config as Record<string, unknown>;
    expect(resumeConfig.project_doc_max_bytes).toBe(0);
    expect(resumeConfig.mcp_servers).toEqual({});
    expect((resumeConfig.features as Record<string, unknown>).shell_tool).toBe(false);

    await resumedSession.close();
  });

  it("a Codex older than the floor refuses a thread without tools", async () => {
    const codexHome = mkdtempSync(join(tmpdir(), "codex-tool-less-old-"));
    onTestFinished(() => rmSync(codexHome, { recursive: true, force: true }));
    const harness = createFakeCodexHarness({ version: "0.158.0" });
    const client = new CodexAppServerAgentClient(logger, { env: { CODEX_HOME: codexHome } });
    const internals = asInternals<{
      goalsEnabledPromise: Promise<boolean> | null;
      autoReviewEnabledPromise: Promise<boolean> | null;
      spawnAppServer: () => Promise<ChildProcessWithoutNullStreams>;
    }>(client);
    internals.goalsEnabledPromise = Promise.resolve(false);
    internals.autoReviewEnabledPromise = Promise.resolve(false);
    internals.spawnAppServer = async () => harness.fakeChild;
    await expect(
      client.createSession({ provider: "codex", cwd: codexHome, toolAccess: "none" }),
    ).rejects.toThrow("Chat-only threads on Codex require Codex 0.159.2 or later.");
  });

  it("Antigravity and other plugin providers refuse a thread without tools (T6)", async () => {
    const { registration, sentInputs } = createFakePluginRegistration("antigravity");
    const registry = new PluginAgentClientRegistry(logger);
    registry.replace([registration]);
    const client = registry.clients().antigravity!;

    await expect(
      client.createSession({
        provider: "antigravity",
        cwd: "/tmp",
        modeId: "full-access",
        toolAccess: "none",
      }),
    ).rejects.toThrow(/does not support toolAccess: "none"/i);

    await expect(
      client.resumeSession(
        {
          provider: "antigravity",
          sessionId: 'plugin:{"version":1,"data":{"sessionId":"agy-1"}}',
          metadata: { cwd: "/tmp" },
        },
        { cwd: "/tmp", toolAccess: "none" },
      ),
    ).rejects.toThrow(/does not support toolAccess: "none"/i);

    // Must never send session.open to the plugin runtime when refusing toolAccess: "none".
    expect(sentInputs).toHaveLength(0);
  });

  it("the manager allows a thread without tools only on Claude and Codex families (T6)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tool-access-manager-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

    const storage = new AgentStorage(join(dir, "agents.json"), logger);
    const codexClient = new CaptureClient("codex-test-acct");
    const agyClient = new CaptureClient("antigravity-test-acct");
    const opencodeClient = new CaptureClient("opencode");
    const manager = new AgentManager({
      logger,
      registry: storage,
      paseoToolsEnabled: true,
      clients: {
        codex: new CaptureClient("codex"),
        "codex-test-acct": codexClient,
        antigravity: new CaptureClient("antigravity"),
        "antigravity-test-acct": agyClient,
        opencode: opencodeClient,
      },
      providerDefinitions: {
        codex: { enabled: true, derivedFromProviderId: null },
        "codex-test-acct": { enabled: true, derivedFromProviderId: "codex" },
        antigravity: { enabled: true, derivedFromProviderId: null },
        "antigravity-test-acct": { enabled: true, derivedFromProviderId: "antigravity" },
        opencode: { enabled: true, derivedFromProviderId: null },
      },
    });

    expect(manager.supportsToolLessLaunch("codex-test-acct")).toBe(true);
    expect(manager.supportsToolLessLaunch("antigravity-test-acct")).toBe(false);
    expect(manager.supportsToolLessLaunch("opencode")).toBe(false);

    await expect(
      manager.createAgent(
        { provider: "antigravity-test-acct", cwd: dir, toolAccess: "none" },
        undefined,
        { workspaceId: undefined },
      ),
    ).rejects.toBeInstanceOf(ToolAccessError);
    expect(agyClient.launches).toHaveLength(0);

    await expect(
      manager.createAgent({ provider: "opencode", cwd: dir, toolAccess: "none" }, undefined, {
        workspaceId: undefined,
      }),
    ).rejects.toThrow(/Claude or Codex/i);

    const codexAgent = await manager.createAgent(
      {
        provider: "codex-test-acct",
        cwd: dir,
        toolAccess: "none",
        attachedNodeIds: ["gpu-box"],
        primaryNodeId: "gpu-box",
        hostExcluded: true,
      },
      undefined,
      { workspaceId: undefined },
    );
    expect(codexClient.launches[0]?.config.toolAccess).toBe("none");
    expect(codexClient.launches[0]?.config.attachedNodeIds).toBeUndefined();
    expect(codexClient.launches[0]?.config.primaryNodeId).toBeUndefined();
    expect(codexClient.launches[0]?.config.hostExcluded).toBeUndefined();
    expect(codexClient.launches[0]?.context?.paseoTools).toBeUndefined();
    await expect(manager.getToolAccess(codexAgent.id)).resolves.toBe("none");
  });
});
