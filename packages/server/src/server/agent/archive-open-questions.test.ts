import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getOpenAgentTabLabel, PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { expect, onTestFinished, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { createProviderSnapshotManagerStub } from "../test-utils/session-stubs.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { archiveAgentCommand } from "./lifecycle-command.js";
import { OpenQuestionArchiveBlockedError, pendingQuestionBlockReason } from "./questions/model.js";
import { createPaseoToolCatalog } from "./tools/paseo-tools.js";

const logger = createTestLogger();

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "agent-open-question-archive-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const storage = new AgentStorage(join(root, "agents"), logger);
  await storage.initialize();
  const pause = vi.fn(async () => {});
  const manager = new AgentManager({
    clients: { codex: createTestAgentClient("codex") },
    registry: storage,
    logger,
  });
  manager.setMessageQueueControl({
    pause,
    wake: vi.fn(),
    acceptedHistory: vi.fn(async () => []),
    recordProviderMessageId: vi.fn(async () => {}),
    reconcileHistory: vi.fn(async () => false),
    suppressHistoryRestoration: vi.fn(),
    queueRestartContinuation: vi.fn(async () => false),
    queueQuestionAnswer: vi.fn(async () => {}),
  });
  onTestFinished(async () => {
    await manager.flush();
    await storage.flush();
  });
  return { root, storage, manager, pause };
}

async function askQuestion(manager: AgentManager, agentId: string): Promise<string> {
  const id = randomUUID();
  await manager.mutateQuestions(agentId, {
    operation: "ask",
    id,
    question: "Should we keep this layout?",
    why: "Needs owner confirmation before moving on.",
    recommendedDefault: "Keep it",
  });
  return id;
}

test("guarded archive blocks a live thread with an open question without pausing its queue, and allows after withdraw", async () => {
  const { root, storage, manager, pause } = await createFixture();
  const agent = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
  });
  const questionId = await askQuestion(manager, agent.id);

  await expect(
    archiveAgentCommand({ agentManager: manager, agentStorage: storage, logger }, agent.id, {
      guardOpenQuestions: true,
    }),
  ).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof OpenQuestionArchiveBlockedError &&
      error.agentId === agent.id &&
      error.blockingAgentId === agent.id &&
      error.reason === "open_question",
  );
  expect(pause).not.toHaveBeenCalled();
  expect((await storage.get(agent.id))?.archivedAt).toBeUndefined();

  await manager.mutateQuestions(agent.id, { operation: "withdraw", id: questionId });
  const archived = await archiveAgentCommand(
    { agentManager: manager, agentStorage: storage, logger },
    agent.id,
    { guardOpenQuestions: true },
  );
  expect(archived.archivedAt).toEqual(expect.any(String));
});

test("guarded archive blocks while an owner answer is undelivered, and allows once delivered", async () => {
  const { root, storage, manager, pause } = await createFixture();
  const agent = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
  });
  const questionId = await askQuestion(manager, agent.id);
  const { questions } = await storage.answerQuestion(agent.id, {
    questionId,
    answer: "Keep it",
    answeredBy: "owner",
  });
  manager.getAgent(agent.id)!.questions = questions;

  await expect(
    archiveAgentCommand({ agentManager: manager, agentStorage: storage, logger }, agent.id, {
      guardOpenQuestions: true,
    }),
  ).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof OpenQuestionArchiveBlockedError &&
      error.blockingAgentId === agent.id &&
      error.reason === "undelivered_answer",
  );
  expect(pause).not.toHaveBeenCalled();

  const delivered = await storage.markAnswerDelivered(agent.id, questionId);
  manager.getAgent(agent.id)!.questions = delivered;

  const archived = await archiveAgentCommand(
    { agentManager: manager, agentStorage: storage, logger },
    agent.id,
    { guardOpenQuestions: true },
  );
  expect(archived.archivedAt).toEqual(expect.any(String));
});

test("guarded archive blocks a stored-only closed thread with an open question", async () => {
  const { root, storage, manager, pause } = await createFixture();
  const agent = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
  });
  await askQuestion(manager, agent.id);
  await manager.closeAgent(agent.id);
  expect(manager.getAgent(agent.id)).toBeNull();

  await expect(
    archiveAgentCommand({ agentManager: manager, agentStorage: storage, logger }, agent.id, {
      guardOpenQuestions: true,
    }),
  ).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof OpenQuestionArchiveBlockedError &&
      error.blockingAgentId === agent.id &&
      error.reason === "open_question",
  );
  expect(pause).not.toHaveBeenCalled();
  expect((await storage.get(agent.id))?.archivedAt).toBeUndefined();
});

test("guarded archive blocks archiving a parent when a cascaded descendant has an open question", async () => {
  const { root, storage, manager, pause } = await createFixture();
  const parent = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
  });
  const child = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
    labels: { [PARENT_AGENT_ID_LABEL]: parent.id },
  });
  const grandchild = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
    labels: { [PARENT_AGENT_ID_LABEL]: child.id },
  });
  await askQuestion(manager, grandchild.id);

  await expect(
    archiveAgentCommand({ agentManager: manager, agentStorage: storage, logger }, parent.id, {
      guardOpenQuestions: true,
    }),
  ).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof OpenQuestionArchiveBlockedError &&
      error.agentId === parent.id &&
      error.blockingAgentId === grandchild.id &&
      error.reason === "open_question",
  );
  expect(pause).not.toHaveBeenCalled();
  expect((await storage.get(parent.id))?.archivedAt).toBeUndefined();
  expect((await storage.get(grandchild.id))?.archivedAt).toBeUndefined();
});

test("guarded archive allows archiving a parent when a child with an open question will detach instead of archiving", async () => {
  const { root, storage, manager } = await createFixture();
  const parent = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
  });
  const otherWorkspaceChild = await manager.createAgent(
    { provider: "codex", cwd: root },
    undefined,
    {
      workspaceId: "wks-2",
      labels: { [PARENT_AGENT_ID_LABEL]: parent.id },
    },
  );
  const openTabChild = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
    labels: {
      [PARENT_AGENT_ID_LABEL]: parent.id,
      [getOpenAgentTabLabel("desktop-client")]: "true",
    },
  });
  await askQuestion(manager, otherWorkspaceChild.id);
  await askQuestion(manager, openTabChild.id);

  const archived = await archiveAgentCommand(
    { agentManager: manager, agentStorage: storage, logger },
    parent.id,
    { guardOpenQuestions: true },
  );
  expect(archived.archivedAt).toEqual(expect.any(String));
  expect((await storage.get(otherWorkspaceChild.id))?.archivedAt).toBeUndefined();
  expect((await storage.get(openTabChild.id))?.archivedAt).toBeUndefined();
});

test("explicit owner archive without guardOpenQuestions still archives a thread with an open question", async () => {
  const { root, storage, manager } = await createFixture();
  const agent = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
  });
  await askQuestion(manager, agent.id);

  const archived = await archiveAgentCommand(
    { agentManager: manager, agentStorage: storage, logger },
    agent.id,
  );
  expect(archived.archivedAt).toEqual(expect.any(String));
  expect((await storage.get(agent.id))?.archivedAt).toBe(archived.archivedAt);
});

test("MCP archive_agent refuses threads with open questions and succeeds once withdrawn", async () => {
  const { root, storage, manager, pause } = await createFixture();
  const coordinator = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
  });
  const child = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
    labels: { [PARENT_AGENT_ID_LABEL]: coordinator.id },
  });
  const questionId = await askQuestion(manager, child.id);

  const catalog = createPaseoToolCatalog({
    agentManager: manager,
    agentStorage: storage,
    providerSnapshotManager: createProviderSnapshotManagerStub(),
    logger,
    callerAgentId: coordinator.id,
  });
  const archiveTool = catalog.getTool("archive_agent");
  expect(archiveTool).toBeDefined();

  await expect(archiveTool!.handler({ agentId: child.id })).rejects.toBeInstanceOf(
    OpenQuestionArchiveBlockedError,
  );
  expect(pause).not.toHaveBeenCalled();
  expect((await storage.get(child.id))?.archivedAt).toBeUndefined();

  await manager.mutateQuestions(child.id, { operation: "withdraw", id: questionId });
  await expect(archiveTool!.handler({ agentId: child.id })).resolves.toMatchObject({
    structuredContent: { success: true },
  });
  expect((await storage.get(child.id))?.archivedAt).toEqual(expect.any(String));
});

test.each(["parent", "child", "grandchild"] as const)(
  "an ask that lands while a guarded archive pauses the queue never leaves the %s archived with an open question",
  async (target) => {
    const { root, storage, manager, pause } = await createFixture();
    const parent = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
      workspaceId: "wks-1",
    });
    const child = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
      workspaceId: "wks-1",
      labels: { [PARENT_AGENT_ID_LABEL]: parent.id },
    });
    const grandchild = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
      workspaceId: "wks-1",
      labels: { [PARENT_AGENT_ID_LABEL]: child.id },
    });
    const targetId = { parent: parent.id, child: child.id, grandchild: grandchild.id }[target];
    let askRefused = false;
    pause.mockImplementationOnce(async () => {
      try {
        await askQuestion(manager, targetId);
      } catch {
        askRefused = true;
      }
    });

    let archiveRefused = false;
    try {
      await archiveAgentCommand(
        { agentManager: manager, agentStorage: storage, logger },
        parent.id,
        {
          guardOpenQuestions: true,
        },
      );
    } catch {
      archiveRefused = true;
    }

    expect(askRefused || archiveRefused).toBe(true);
    for (const id of [parent.id, child.id, grandchild.id]) {
      const record = await storage.get(id);
      if (record?.archivedAt) expect(pendingQuestionBlockReason(record.questions)).toBeNull();
    }
  },
);

test("an agent's workspace archive is refused while any thread in it has an open question, and holds asks while it runs", async () => {
  const { root, manager } = await createFixture();
  const quiet = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
  });
  const asking = await manager.createAgent({ provider: "codex", cwd: root }, undefined, {
    workspaceId: "wks-1",
  });
  await askQuestion(manager, asking.id);
  const run = vi.fn(async () => "archived");
  await expect(manager.guardQuestionArchive([quiet.id, asking.id], run)).rejects.toBeInstanceOf(
    OpenQuestionArchiveBlockedError,
  );
  expect(run).not.toHaveBeenCalled();

  // While a clean workspace archive runs, a new ask on any of its threads is refused.
  let askRefused = false;
  await manager.guardQuestionArchive([quiet.id], async () => {
    try {
      await askQuestion(manager, quiet.id);
    } catch {
      askRefused = true;
    }
  });
  expect(askRefused).toBe(true);
});
