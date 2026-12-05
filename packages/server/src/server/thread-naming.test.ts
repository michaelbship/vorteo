import { describe, expect, test, vi } from "vitest";
import pino from "pino";
import type { AgentManager } from "./agent/agent-manager.js";
import { generateStructuredAgentResponseWithFallback } from "./agent/agent-response-loop.js";
import { resolveFirstAgentPromptTitle } from "./agent/create-agent-title.js";
import { ThreadNaming } from "./thread-naming.js";
import type { PersistedWorkspaceRecord, WorkspaceRegistry } from "./workspace-registry.js";

const names = ["Workspace auto-naming", "Rename suggestions", "Tab titles"];
const message = `Please make new workspaces and tabs take the first suggested name automatically. ${"Context. ".repeat(200)}TAIL`;

function fixture(input: {
  text?: string;
  agentTitle?: string | null;
  workspaceTitle?: string | null;
  otherThreadPrompted?: boolean;
}) {
  const text = input.text ?? message;
  const provisionalTitle = resolveFirstAgentPromptTitle({ prompt: text });
  const agentTitles = new Map([["agent", input.agentTitle ?? provisionalTitle]]);
  let workspace = {
    workspaceId: "workspace",
    title: input.workspaceTitle ?? null,
    archivedAt: null,
  } as PersistedWorkspaceRecord;
  const agentManager = {
    getFirstAgentPrompt: async () => ({ sourceId: "agent:1", prompt: text }),
    hasPromptedOtherAgentInWorkspace: async () => input.otherThreadPrompted ?? false,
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
  const generate = vi.fn(async () => ({ titles: [...names] }));
  const emitWorkspaceUpdateForWorkspaceId = vi.fn(async () => undefined);
  const naming = new ThreadNaming({
    agentManager,
    workspaceRegistry,
    providerSnapshotManager: { listProviders: async () => [] },
    readDaemonConfig: () => ({
      metadataGeneration: { providers: [{ provider: "codex", model: "configured-model" }] },
    }),
    emitWorkspaceUpdateForWorkspaceId,
    logger: pino({ level: "silent" }),
    generate: generate as unknown as typeof generateStructuredAgentResponseWithFallback,
  });
  const nameAgent = () =>
    naming.nameAgent({
      agentId: "agent",
      workspaceId: "workspace",
      cwd: "/tmp",
      text,
      provisionalTitle,
    });
  return {
    naming,
    nameAgent,
    generate,
    emitWorkspaceUpdateForWorkspaceId,
    agentTitle: () => agentTitles.get("agent"),
    workspaceTitle: () => workspace.title,
  };
}

describe("thread naming", () => {
  test("one call names the thread and its unnamed workspace, and rename offers the same names", async () => {
    const subject = fixture({});

    await subject.nameAgent();

    expect(subject.agentTitle()).toBe(names[0]);
    expect(subject.workspaceTitle()).toBe(names[0]);
    expect(subject.emitWorkspaceUpdateForWorkspaceId).toHaveBeenCalledWith("workspace");
    expect(
      await subject.naming.suggestForAgent({ agentId: "agent", cwd: "/tmp", regenerate: false }),
    ).toEqual(names);
    expect(subject.generate).toHaveBeenCalledOnce();
    const [call] = subject.generate.mock.calls[0] as unknown as [
      { prompt: string; agentConfigOverrides: unknown },
    ];
    expect(call.agentConfigOverrides).toEqual({ title: "Thread names", internal: true });
    // Only the opening of a long message is sent.
    expect(call.prompt).toContain("Please make new workspaces and tabs");
    expect(call.prompt).not.toContain("TAIL");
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
      setup: { otherThreadPrompted: true },
      expected: { agent: names[0], workspace: null },
    },
  ])("$case", async ({ setup, expected }) => {
    const subject = fixture(setup);

    await subject.nameAgent();

    expect({ agent: subject.agentTitle(), workspace: subject.workspaceTitle() }).toEqual(expected);
  });

  test("a message of a few words names itself without a model call", async () => {
    const subject = fixture({ text: "fix the build" });

    await subject.nameAgent();

    expect(subject.generate).not.toHaveBeenCalled();
    expect(subject.agentTitle()).toBe("fix the build");
    expect(subject.workspaceTitle()).toBe("fix the build");
  });
});
