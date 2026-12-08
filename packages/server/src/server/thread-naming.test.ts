import { afterEach, describe, expect, test, vi } from "vitest";
import pino from "pino";
import type { AgentManager } from "./agent/agent-manager.js";
import { generateStructuredAgentResponseWithFallback } from "./agent/agent-response-loop.js";
import { resolveFirstAgentPromptTitle } from "./agent/create-agent-title.js";
import { cleanNames, NAMING_TIMEOUT_MS, ThreadNaming } from "./thread-naming.js";
import type { PersistedWorkspaceRecord, WorkspaceRegistry } from "./workspace-registry.js";

const names = ["Workspace auto-naming", "Rename suggestions", "Tab titles"];
const message = `Please make new workspaces and tabs take the first suggested name automatically. ${"Context. ".repeat(200)}TAIL`;
const OWN_ACCOUNT = "claude-account-1";

function fixture(
  input: {
    text?: string;
    provider?: string;
    agentTitle?: string;
    workspaceTitle?: string | null;
    otherThread?: boolean;
    manualProviders?: Array<{ provider: string; model?: string }>;
  } = {},
) {
  const text = input.text ?? message;
  const provisionalTitle = resolveFirstAgentPromptTitle({ prompt: text });
  const agentTitles = new Map([["agent", input.agentTitle ?? provisionalTitle]]);
  let workspace = {
    workspaceId: "workspace",
    title: input.workspaceTitle ?? null,
    archivedAt: null,
  } as PersistedWorkspaceRecord;
  const agentManager = {
    isPrivateFactoryAcceptance: () => false,
    supportsToolLessLaunch: (provider: string) => provider.startsWith("claude"),
    getFirstAgentPrompt: async () => ({ sourceId: "agent:1", prompt: text }),
    getFirstWorkspacePrompt: async () => ({ sourceId: "agent:1", prompt: text }),
    hasOtherAgentInWorkspace: async () => input.otherThread ?? false,
    replaceTitleIfUnchanged: async (agentId: string, expected: string, next: string) => {
      if (agentTitles.get(agentId) !== expected) return false;
      agentTitles.set(agentId, next);
      return true;
    },
  } as unknown as AgentManager;
  const workspaceRegistry: Pick<WorkspaceRegistry, "get" | "update"> = {
    get: async () => workspace,
    update: async (_id, mutate) => {
      workspace = mutate(workspace);
      return workspace;
    },
  };
  // Like the real fallback loop, report which candidate wrote the names.
  const generate = vi.fn(
    async (options: { providers: unknown[]; onSucceeded?: (candidate: unknown) => void }) => {
      options.onSucceeded?.(options.providers[0]);
      return { titles: [...names] };
    },
  );
  const naming = new ThreadNaming({
    agentManager,
    workspaceRegistry,
    providerSnapshotManager: {
      listProviders: async () =>
        [OWN_ACCOUNT, "claude-account-2", "codex"].map((provider) => ({
          provider,
          enabled: true,
          status: "ready",
          models: [{ id: provider === "codex" ? "gpt-5.4-mini" : "claude-haiku", label: "" }],
        })) as never,
    },
    readDaemonConfig: () => ({
      metadataGeneration: { providers: input.manualProviders ?? [] },
    }),
    emitWorkspaceUpdateForWorkspaceId: vi.fn(async () => undefined),
    logger: pino({ level: "silent" }),
    generate: generate as unknown as typeof generateStructuredAgentResponseWithFallback,
  });
  const nameAgent = () =>
    naming.nameAgent({
      agentId: "agent",
      provider: input.provider ?? OWN_ACCOUNT,
      workspaceId: "workspace",
      cwd: "/tmp",
      text,
      provisionalTitle,
    });
  const callArgs = (index = 0) =>
    generate.mock.calls[index]?.[0] as unknown as {
      prompt: string;
      providers: unknown;
      lean: boolean;
    };
  return {
    naming,
    nameAgent,
    generate,
    callArgs,
    provisionalTitle,
    agentTitle: () => agentTitles.get("agent"),
    workspaceTitle: () => workspace.title,
  };
}

afterEach(() => vi.useRealTimers());

describe("thread naming", () => {
  test("one call on the thread's own account names the thread and its unnamed workspace", async () => {
    const subject = fixture();

    await subject.nameAgent();

    expect(subject.agentTitle()).toBe(names[0]);
    expect(subject.workspaceTitle()).toBe(names[0]);
    const rename = { cwd: "/tmp", regenerate: false };
    // Rename shows which account and model wrote the names.
    const suggestions = {
      titles: names,
      writer: { provider: OWN_ACCOUNT, model: "claude-haiku" },
    };
    expect(
      await subject.naming.suggestForAgent({ ...rename, agentId: "agent", provider: OWN_ACCOUNT }),
    ).toEqual(suggestions);
    expect(
      await subject.naming.suggestForWorkspace({
        ...rename,
        workspaceId: "workspace",
        providerOf: async () => OWN_ACCOUNT,
      }),
    ).toEqual(suggestions);
    expect(subject.generate).toHaveBeenCalledOnce();
    expect(subject.callArgs()).toMatchObject({
      lean: true,
      providers: [{ provider: OWN_ACCOUNT, model: "claude-haiku" }],
    });
    // Only the opening of a long message is sent.
    expect(subject.callArgs().prompt).toContain("Please make new workspaces and tabs");
    expect(subject.callArgs().prompt).not.toContain("TAIL");
  });

  test.each([
    {
      case: "a renamed thread keeps its name",
      setup: { agentTitle: "renaming tabs" },
      expected: { agent: "renaming tabs", workspace: names[0] },
    },
    {
      case: "a named workspace keeps its name",
      setup: { workspaceTitle: "Vorteo fixes 2" },
      expected: { agent: names[0], workspace: "Vorteo fixes 2" },
    },
    {
      case: "a later thread does not name the workspace",
      setup: { otherThread: true },
      expected: { agent: names[0], workspace: null },
    },
  ])("$case", async ({ setup, expected }) => {
    const subject = fixture(setup);

    await subject.nameAgent();

    expect({ agent: subject.agentTitle(), workspace: subject.workspaceTitle() }).toEqual(expected);
  });

  test("in Automatic mode a thread on one Claude account never causes a call on another", async () => {
    const subject = fixture({ provider: "claude-account-2" });

    await subject.nameAgent();
    await subject.naming.suggestForAgent({
      agentId: "agent",
      provider: "claude-account-2",
      cwd: "/tmp",
      regenerate: true,
    });

    expect(subject.generate).toHaveBeenCalledTimes(2);
    for (const index of [0, 1]) {
      expect(subject.callArgs(index).providers).toEqual([
        { provider: "claude-account-2", model: "claude-haiku" },
      ]);
    }
  });

  test("a Codex thread keeps its first-line title unless the owner chose metadata models", async () => {
    const automatic = fixture({ provider: "codex" });
    await automatic.nameAgent();
    expect(automatic.generate).not.toHaveBeenCalled();
    expect(automatic.agentTitle()).toBe(automatic.provisionalTitle);

    const manual = fixture({
      provider: "codex",
      manualProviders: [{ provider: "claude-account-2", model: "claude-haiku" }],
    });
    await manual.nameAgent();
    expect(manual.callArgs().providers).toEqual([
      expect.objectContaining({ provider: "claude-account-2" }),
    ]);
    expect(manual.agentTitle()).toBe(names[0]);
    const rename = { agentId: "agent", provider: "codex", cwd: "/tmp", regenerate: false };
    expect((await manual.naming.suggestForAgent(rename)).writer).toEqual({
      provider: "claude-account-2",
      model: "claude-haiku",
    });
  });

  test("a message of a few words names only its tab, without a model call", async () => {
    const subject = fixture({ text: "continue" });

    await subject.nameAgent();

    expect(subject.generate).not.toHaveBeenCalled();
    expect(subject.agentTitle()).toBe("continue");
    // The workspace keeps its folder or branch name rather than becoming "continue".
    expect(subject.workspaceTitle()).toBeNull();
  });

  test("automatic naming and an open Rename dialog share one call", async () => {
    const subject = fixture();

    await Promise.all([
      subject.nameAgent(),
      subject.naming.suggestForAgent({
        agentId: "agent",
        provider: OWN_ACCOUNT,
        cwd: "/tmp",
        regenerate: false,
      }),
    ]);

    expect(subject.generate).toHaveBeenCalledOnce();
  });

  test("a failed call keeps the first-line title and a later call still works", async () => {
    const subject = fixture();
    subject.generate.mockRejectedValueOnce(new Error("provider unavailable"));

    await expect(subject.nameAgent()).rejects.toThrow("provider unavailable");
    expect(subject.agentTitle()).toBe(subject.provisionalTitle);

    await subject.nameAgent();
    expect(subject.agentTitle()).toBe(names[0]);
  });

  test("a stuck call times out and frees its slot", async () => {
    vi.useFakeTimers();
    const subject = fixture();
    subject.generate.mockImplementation(() => new Promise(() => undefined));
    const stuck = [1, 2].map((index) =>
      subject.naming.suggest({ text: `${index} ${message}`, cwd: "/tmp", provider: OWN_ACCOUNT }),
    );
    const settled = Promise.allSettled(stuck);
    await vi.advanceTimersByTimeAsync(NAMING_TIMEOUT_MS);
    expect((await settled).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    // Each stuck call was aborted, which cancels its provider run.
    for (const index of [0, 1]) {
      expect((subject.callArgs(index) as { signal: AbortSignal }).signal.aborted).toBe(true);
    }

    subject.generate.mockResolvedValue({ titles: names });
    await expect(
      subject.naming.suggest({ text: message, cwd: "/tmp", provider: OWN_ACCOUNT }),
    ).resolves.toMatchObject({ titles: names });
  });

  test("names are single-line, visible, unquoted, at most 40 characters and not repeated", () => {
    expect(
      cleanNames([
        '"Workspace‮ auto-naming."',
        "workspace AUTO-naming",
        "Line one\nline two",
        "A name that runs on well past the forty character limit",
        `${"x".repeat(39)}😀tail`,
      ]),
    ).toEqual([
      "Workspace auto-naming",
      "A name that runs on well past the forty",
      `${"x".repeat(39)}😀`,
    ]);
  });
});
