import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { workerHold } from "@getpaseo/protocol/worker-finish";
import { expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { PreviewsService } from "../../previews/service.js";
import { PreviewStore } from "../../previews/store.js";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";
import { createProviderSnapshotManagerStub } from "../../test-utils/session-stubs.js";
import { AgentManager } from "../agent-manager.js";
import { toAgentPayload } from "../agent-projections.js";
import { AgentStorage } from "../agent-storage.js";
import { SignedOutAccounts } from "../sign-in/signed-out-accounts.js";
import { createPaseoToolCatalog } from "../tools/paseo-tools.js";
import type { SupervisorQuestionNotification } from "./escalation.js";
import { AUTO_EXTRACT_ASKED_BY, OpenQuestionArchiveBlockedError, QuestionError } from "./model.js";

const logger = createTestLogger();

interface QueuedAnswer {
  agentId: string;
  questionId: string;
  text: string;
}

const ChildQuestionsListResponseSchema = z.object({
  questions: z.array(
    z.object({
      agentId: z.string(),
      question: z.object({ id: z.string() }),
    }),
  ),
});

async function createEscalationFixture(options?: {
  timeoutMs?: number;
  totalCapMs?: number;
  retryDelaysMs?: readonly number[];
  fallbackRetryMs?: number;
  now?: () => number;
  isProviderOutOfUse?: (provider: string) => boolean;
}) {
  const root = await mkdtemp(join(tmpdir(), "question-supervisor-climb-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const storage = new AgentStorage(join(root, "agents"), logger);
  await storage.initialize();

  const notifications: SupervisorQuestionNotification[] = [];
  const queuedAnswers: QueuedAnswer[] = [];

  const manager = new AgentManager({
    clients: { codex: createTestAgentClient("codex"), claude: createTestAgentClient("claude") },
    registry: storage,
    logger,
    questionEscalationTimeoutMs: options?.timeoutMs ?? 60_000,
    ...(options?.totalCapMs !== undefined
      ? { questionEscalationTotalCapMs: options.totalCapMs }
      : {}),
    ...(options?.retryDelaysMs ? { questionEscalationRetryDelaysMs: options.retryDelaysMs } : {}),
    ...(options?.fallbackRetryMs !== undefined
      ? { questionEscalationFallbackRetryMs: options.fallbackRetryMs }
      : {}),
    ...(options?.now ? { now: options.now } : {}),
    ...(options?.isProviderOutOfUse ? { isProviderOutOfUse: options.isProviderOutOfUse } : {}),
  });

  const previewStore = new PreviewStore(join(root, "previews"));
  const previews = new PreviewsService({
    store: previewStore,
    describeAgent: (agentId) => {
      const live = manager.getAgent(agentId);
      if (!live) return null;
      return { title: live.config.title, workspaceId: live.workspaceId };
    },
    describeStoredAgent: (agentId) => {
      const rec = storage.getLoadedRecord(agentId);
      if (!rec) return null;
      return { title: rec.title, workspaceId: rec.workspaceId };
    },
    onChanged: () => {},
    loopbackBaseUrl: () => null,
    warn: () => {},
  });
  manager.previews = previews;

  manager.setMessageQueueControl({
    pause: vi.fn(async () => {}),
    wake: vi.fn(),
    acceptedHistory: vi.fn(async () => []),
    recordProviderMessageId: vi.fn(async () => {}),
    reconcileHistory: vi.fn(async () => false),
    suppressHistoryRestoration: vi.fn(),
    queueRestartContinuation: vi.fn(async () => false),
    queueQuestionAnswer: vi.fn(async (agentId: string, questionId: string, text: string) => {
      queuedAnswers.push({ agentId, questionId, text });
    }),
  });

  manager.setQuestionEscalationNotifier((notification) => {
    notifications.push(notification);
  });

  onTestFinished(async () => {
    await manager.flushForShutdown();
    await storage.flush();
  });

  function toolFor(callerAgentId: string, name: string) {
    const catalog = createPaseoToolCatalog({
      agentManager: manager,
      agentStorage: storage,
      providerSnapshotManager: createProviderSnapshotManagerStub(),
      logger,
      callerAgentId,
    });
    const tool = catalog.getTool(name);
    expect(tool, `tool ${name} should be registered`).toBeDefined();
    return tool!;
  }

  return { root, storage, manager, previews, notifications, queuedAnswers, toolFor };
}

function waitForOwnerQuestion(manager: AgentManager, questionId: string): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  manager.setQuestionAskedCallback(({ question }) => {
    if (question.id === questionId) resolve();
  });
  return promise;
}

function waitForSupervisorQuestion(
  manager: AgentManager,
  notifications: SupervisorQuestionNotification[],
  questionId: string,
  supervisorId: string,
): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  manager.setQuestionEscalationNotifier((notification) => {
    notifications.push(notification);
    if (notification.questionId === questionId && notification.recipientId === supervisorId) {
      resolve();
    }
  });
  return promise;
}

test("solo thread with no supervisor goes straight to owner inbox immediately", async () => {
  const { root, manager, notifications } = await createEscalationFixture();
  const solo = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Solo" },
    undefined,
    {
      workspaceId: "wks-solo",
    },
  );
  const qid = randomUUID();
  await manager.mutateQuestions(solo.id, {
    operation: "ask",
    id: qid,
    question: "Pick option A or B?",
    why: "Direct solo chat choice.",
    recommendedDefault: "Option A",
  });

  const payload = toAgentPayload(manager.getAgent(solo.id)!);
  expect(payload.questions).toHaveLength(1);
  expect(payload.questions?.[0]?.audience).toBeUndefined();
  expect(payload.triageQuestions).toBeUndefined();
  expect(notifications).toEqual([]);
});

test("3-level supervisor review stays out of owner inbox until past top supervisor and upgrades visual v2 on originator", async () => {
  const { root, storage, manager, previews, notifications, toolFor } =
    await createEscalationFixture();

  const coord = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Coordinator" },
    undefined,
    { workspaceId: "wks-coord" },
  );
  const task = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Roof Task" },
    undefined,
    {
      workspaceId: "wks-roof",
      createdByAgentId: coord.id,
      labels: { [PARENT_AGENT_ID_LABEL]: coord.id },
    },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Quote Checker" },
    undefined,
    {
      workspaceId: "wks-roof",
      createdByAgentId: task.id,
      labels: { [PARENT_AGENT_ID_LABEL]: task.id },
    },
  );

  // Helper publishes v1 visual on its own gallery and asks once.
  const v1File = join(root, "roof-v1.html");
  await writeFile(v1File, "<html><body>v1 quotes</body></html>");
  const v1 = await previews.publish(
    { title: "Roof Quotes", kind: "web", lineage: "roof-quotes", path: v1File },
    helper.id,
  );
  const qid = randomUUID();
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "Cheapest quote skips ice shield — accept or require it?",
    why: `Spotted missing line item in [Roof Quotes](vorteo-artifact:${v1.id}).`,
    recommendedDefault: "Require ice shield",
  });

  // Out of owner inbox (`questions`), visible in `triageQuestions`, notified Task Thread.
  let payload = toAgentPayload(manager.getAgent(helper.id)!);
  expect(payload.questions).toEqual([]);
  expect(payload.triageQuestions).toHaveLength(1);
  expect(payload.triageQuestions?.[0]?.reviewerAgentId).toBe(task.id);
  expect(notifications).toHaveLength(1);
  expect(notifications[0]?.recipientId).toBe(task.id);

  // Archive lock protects helper mid-climb, and workerHold marks it "waiting" (not "needs_you").
  const hold = workerHold({
    status: "idle",
    turnOpen: false,
    pendingPermissionCount: 0,
    questions: payload.questions,
    triageQuestions: payload.triageQuestions,
  });
  expect(hold).toBe("waiting");
  await expect(
    toolFor(task.id, "archive_agent").handler({ agentId: helper.id }),
  ).rejects.toBeInstanceOf(OpenQuestionArchiveBlockedError);

  // Task Thread lists pending child questions, upgrades visual to v2, and escalates to Coordinator.
  const listed = ChildQuestionsListResponseSchema.parse(
    (await toolFor(task.id, "get_questions").handler({ scope: "children" })).structuredContent,
  );
  expect(listed.questions).toHaveLength(1);
  expect(listed.questions[0]?.agentId).toBe(helper.id);

  const v2File = join(root, "roof-v2.html");
  await writeFile(v2File, "<html><body>v2 quotes with budget comparison</body></html>");
  await toolFor(task.id, "update_questions").handler({
    mutation: {
      operation: "escalate",
      agentId: helper.id,
      id: qid,
      question: "Require ice-and-water shield (+$900) on the roof bid?",
      why: "Added full budget comparison across all 3 bids.",
      note: "Passing to Coordinator to check home budget ceiling.",
      artifact: { title: "Roof Quotes", kind: "web", lineage: "roof-quotes", path: v2File },
    },
  });

  // Still out of owner inbox while Coordinator reviews!
  payload = toAgentPayload(manager.getAgent(helper.id)!);
  expect(payload.questions).toEqual([]);
  expect(payload.triageQuestions?.[0]?.reviewerAgentId).toBe(coord.id);
  expect(notifications).toHaveLength(2);
  expect(notifications[1]?.recipientId).toBe(coord.id);

  // Upgraded v2 visual landed right inside helper's workspace gallery under the same lineage!
  const helperGallery = await previews.galleryFor(helper.id);
  const lineageVersions = helperGallery.versions.filter((v) => v.lineage === "roof-quotes");
  expect(lineageVersions.map((v) => v.number).sort()).toEqual([1, 2]);
  const v2 = lineageVersions.find((v) => v.number === 2)!;
  expect(payload.triageQuestions?.[0]?.why).toContain(`vorteo-artifact:${v2.id}`);

  // Coordinator passes past top supervisor -> NOW pops up in Global Open Questions, pinned to helper!
  await toolFor(coord.id, "update_questions").handler({
    mutation: {
      operation: "escalate",
      agentId: helper.id,
      id: qid,
      note: "Genuinely an owner preference call.",
    },
  });

  payload = toAgentPayload(manager.getAgent(helper.id)!);
  expect(payload.triageQuestions).toBeUndefined();
  expect(payload.questions).toHaveLength(1);
  expect(payload.questions?.[0]).toMatchObject({
    id: qid,
    askedBy: helper.id,
    audience: "owner",
    question: "Require ice-and-water shield (+$900) on the roof bid?",
  });
  expect(payload.questions?.[0]?.escalationTrail?.map((h) => h.action)).toEqual([
    "asked",
    "escalated",
    "escalated",
  ]);
  expect((await storage.get(coord.id))?.questions ?? []).toEqual([]);
});

test("supervisor resolves child question directly and wakes helper with zero owner inbox noise", async () => {
  const { root, manager, queuedAnswers, toolFor } = await createEscalationFixture();
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Coordinator" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Worker" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const qid = randomUUID();
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "Use dark or light default theme?",
    why: "Needs confirmation of existing preference.",
    recommendedDefault: "Dark",
  });

  await toolFor(supervisor.id, "update_questions").handler({
    mutation: {
      operation: "resolve",
      agentId: helper.id,
      id: qid,
      answer: "Dark — owner set dark default yesterday.",
    },
  });

  const payload = toAgentPayload(manager.getAgent(helper.id)!);
  expect(payload.triageQuestions).toBeUndefined();
  expect(payload.questions?.[0]).toMatchObject({
    status: "answered",
    answeredBy: supervisor.id,
    answeredByRole: "supervisor",
    answeredByTitle: "Coordinator",
  });
  expect(queuedAnswers).toHaveLength(1);
  expect(queuedAnswers[0]?.agentId).toBe(helper.id);
  expect(queuedAnswers[0]?.text).toContain("Your supervisor (Coordinator) answered");
});

test("stall timeout auto-advances and archiving a supervisor immediately promotes to owner", async () => {
  const hopTimeoutMs = 40;
  let now = Date.now();
  const { root, manager, notifications } = await createEscalationFixture({
    timeoutMs: hopTimeoutMs,
    now: () => now,
  });
  const topSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Coordinator" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const midSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Mid Supervisor" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: topSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: topSupervisor.id },
    },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-2",
      createdByAgentId: midSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: midSupervisor.id },
    },
  );
  const qid = randomUUID();
  const supervisorNotified = waitForSupervisorQuestion(
    manager,
    notifications,
    qid,
    topSupervisor.id,
  );
  const asked = await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "Stall test question?",
    why: "Verifying fail-safe auto-promotion.",
    recommendedDefault: "Proceed",
  });

  // Expire only the middle supervisor's deadline before archiving the top supervisor.
  const question = asked.find((item) => item.id === qid);
  if (!question) throw new Error("The supervisor question was not saved.");
  now = Date.parse(question.reviewerAssignedAt ?? question.askedAt) + hopTimeoutMs;
  await supervisorNotified;
  expect(manager.getAgent(helper.id)?.questions?.find((q) => q.id === qid)?.reviewerAgentId).toBe(
    topSupervisor.id,
  );
  expect(notifications.some((n) => n.recipientId === topSupervisor.id)).toBe(true);

  // Archive topSupervisor -> immediately promotes to owner!
  await manager.archiveAgent(topSupervisor.id);
  const finalQ = manager.getAgent(helper.id)?.questions?.find((item) => item.id === qid);
  expect(finalQ?.audience).toBe("owner");
  expect(finalQ?.escalatedToOwnerAt).toEqual(expect.any(String));
  expect(finalQ?.escalationTrail?.map((h) => h.action)).toEqual([
    "asked",
    "stall_escalated",
    "stall_escalated",
  ]);
});

test("owner early answer supersedes in-flight supervisor review cleanly", async () => {
  const { root, manager, queuedAnswers, toolFor } = await createEscalationFixture();
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const qid = randomUUID();
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "Approve quick tweak?",
    why: "Owner happened to peek in early.",
    recommendedDefault: "Yes",
  });

  await manager.answerQuestion(helper.id, {
    questionId: qid,
    answer: "Yes, go ahead",
    answeredBy: "mobile:owner",
  });
  expect(queuedAnswers).toHaveLength(1);
  expect(queuedAnswers[0]?.text).toContain("The owner answered your open question");

  await expect(
    toolFor(supervisor.id, "update_questions").handler({
      mutation: {
        operation: "resolve",
        agentId: helper.id,
        id: qid,
        answer: "Different supervisor answer",
      },
    }),
  ).rejects.toBeInstanceOf(QuestionError);
});

test("restoreQuestionEscalationTimers auto-promotes questions whose supervisor became unavailable during downtime", async () => {
  const { root, storage, manager } = await createEscalationFixture();
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-2",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const qid = randomUUID();
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "Downtime check?",
    why: "Simulates supervisor archived while daemon was stopped.",
    recommendedDefault: "Proceed",
  });
  await manager.flushForShutdown();

  // Simulate supervisor archived on disk while daemon was offline, then a fresh manager restarts.
  const supervisorRec = (await storage.get(supervisor.id))!;
  await storage.upsert({ ...supervisorRec, archivedAt: new Date().toISOString() });

  const restarted = new AgentManager({
    clients: { codex: createTestAgentClient("codex") },
    registry: storage,
    logger,
  });
  restarted.setQuestionEscalationNotifier(() => {});
  await restarted.restoreQuestionEscalationTimers();
  onTestFinished(async () => {
    await restarted.flushForShutdown();
  });

  const saved = (await storage.get(helper.id))?.questions?.find((item) => item.id === qid);
  expect(saved?.audience).toBe("owner");
  expect(saved?.escalatedToOwnerAt).toEqual(expect.any(String));
});

test("stored-only (closed) subagent broadcasts promoted questions and clears triageQuestions", async () => {
  const { root, manager, toolFor } = await createEscalationFixture();
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Closed Helper" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const qid = randomUUID();
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "Closed-thread broadcast check?",
    why: "Child closed while supervisor reviewed.",
    recommendedDefault: "Proceed",
  });
  await manager.closeAgent(helper.id);
  expect(manager.getAgent(helper.id)).toBeNull();

  const payloads: Array<ReturnType<typeof toAgentPayload>> = [];
  const unsubscribe = manager.subscribe((event) => {
    if (event.type === "agent_state" && event.agent.id === helper.id) {
      payloads.push(toAgentPayload(event.agent));
    }
  });
  onTestFinished(unsubscribe);

  await toolFor(supervisor.id, "update_questions").handler({
    mutation: { operation: "escalate", agentId: helper.id, id: qid, note: "Need owner." },
  });

  const latest = payloads.at(-1);
  expect(latest).toBeDefined();
  expect(latest?.triageQuestions).toBeUndefined();
  expect(latest?.questions?.find((q) => q.id === qid)).toMatchObject({
    id: qid,
    status: "open",
    audience: "owner",
  });
});

test("failed or archived escalate with artifact leaves no orphaned artifact version on originator", async () => {
  const { root, storage, manager, previews, toolFor } = await createEscalationFixture();
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const qid = randomUUID();
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "Rollback check?",
    why: "Initial draft.",
    recommendedDefault: "Keep",
  });

  const v2File = join(root, "orphan-check.html");
  await writeFile(v2File, "<html><body>candidate</body></html>");

  // 1) Race: force registry.escalateQuestion to fail after preview publish -> artifact must roll back.
  const escalateSpy = vi
    .spyOn(storage, "escalateQuestion")
    .mockRejectedValueOnce(new QuestionError("conflict", "Raced with concurrent answer."));
  await expect(
    toolFor(supervisor.id, "update_questions").handler({
      mutation: {
        operation: "escalate",
        agentId: helper.id,
        id: qid,
        artifact: { title: "Draft", kind: "web", lineage: "orphan-lineage", path: v2File },
      },
    }),
  ).rejects.toBeInstanceOf(QuestionError);
  escalateSpy.mockRestore();
  expect((await previews.galleryFor(helper.id)).versions).toEqual([]);

  // 2) Archived child: fails fast before publishing any artifact.
  await manager.archiveAgent(helper.id);
  await expect(
    toolFor(supervisor.id, "update_questions").handler({
      mutation: {
        operation: "escalate",
        agentId: helper.id,
        id: qid,
        artifact: { title: "Draft", kind: "web", lineage: "orphan-lineage", path: v2File },
      },
    }),
  ).rejects.toBeInstanceOf(QuestionError);
  expect((await previews.galleryFor(helper.id)).versions).toEqual([]);
});

test("answerQuestion omits sibling supervisor-stage open questions from its returned array", async () => {
  const { root, manager, toolFor } = await createEscalationFixture();
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const q1 = randomUUID();
  const q2 = randomUUID();
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: q1,
    question: "Owner-facing question?",
    why: "Will be escalated to owner.",
    recommendedDefault: "Yes",
  });
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: q2,
    question: "Sibling supervisor-review question?",
    why: "Still under supervisor review.",
    recommendedDefault: "Wait",
  });

  // Escalate only q1 to owner; q2 remains open in supervisor triage.
  await toolFor(supervisor.id, "update_questions").handler({
    mutation: { operation: "escalate", agentId: helper.id, id: q1 },
  });

  const returned = await manager.answerQuestion(helper.id, {
    questionId: q1,
    answer: "Yes",
    answeredBy: "browser:owner",
  });
  expect(returned.map((q) => q.id)).toEqual([q1]);
  expect((await manager.readQuestions(helper.id)).map((q) => q.id)).toEqual([q1, q2]);
});

test("archiving a parent cascades same-workspace children without waking top supervisor", async () => {
  const { root, storage, manager, notifications } = await createEscalationFixture();
  const topSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Top Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const midSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Mid Supervisor" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: topSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: topSupervisor.id },
    },
  );
  const child = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Same Workspace Child" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: midSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: midSupervisor.id },
    },
  );
  const qid = randomUUID();
  await manager.mutateQuestions(child.id, {
    operation: "ask",
    id: qid,
    question: "Should cascade without waking top supervisor?",
    why: "Same workspace child will archive with midSupervisor.",
    recommendedDefault: "Yes",
  });
  expect(notifications).toHaveLength(1);
  expect(notifications[0]?.recipientId).toBe(midSupervisor.id);

  // Archiving midSupervisor cascades child in wks-1; topSupervisor must NOT be woken for the archived child.
  await manager.archiveAgent(midSupervisor.id);
  expect((await storage.get(child.id))?.archivedAt).toBeDefined();
  expect(notifications).toHaveLength(1);
});

test("idempotent ask retry does not double-notify, and sync failure returns fresh post-fallback state", async () => {
  const { root, manager, notifications } = await createEscalationFixture();
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const q1 = randomUUID();
  const askPayload = {
    operation: "ask" as const,
    id: q1,
    question: "Idempotent check?",
    why: "Same UUID asked twice.",
    recommendedDefault: "Once",
  };
  await manager.mutateQuestions(helper.id, askPayload);
  await manager.mutateQuestions(helper.id, askPayload);
  expect(notifications).toHaveLength(1);

  // Synchronous notifier failure immediately auto-advances and returns the updated owner-stage state.
  manager.setQuestionEscalationNotifier(() => {
    throw new Error("Supervisor transport down");
  });
  const q2 = randomUUID();
  const returned = await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: q2,
    question: "Sync failure fallback?",
    why: "Notifier throws synchronously.",
    recommendedDefault: "Promote",
  });
  expect(returned.find((q) => q.id === q2)).toMatchObject({
    id: q2,
    audience: "owner",
    status: "open",
  });
});

test("prepareForShutdown suppresses stall timers and async failure fallback; startup restore promotes expired deadlines immediately", async () => {
  let fakeNow = Date.now();
  const { root, storage, manager } = await createEscalationFixture({
    timeoutMs: 60_000,
    now: () => fakeNow,
  });
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-2",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const qid = randomUUID();
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "Shutdown and expired-restore check?",
    why: "Verify shutdown safety and startup expiry.",
    recommendedDefault: "Proceed",
  });

  // During shutdown, async notification failure must NOT dump question into owner inbox.
  manager.prepareForShutdown();
  await manager.handleSupervisorNotificationFailure(helper.id, qid, supervisor.id);
  expect((await storage.get(helper.id))?.questions?.find((q) => q.id === qid)?.audience).toBe(
    "supervisor",
  );
  await manager.flushForShutdown();

  // Simulate 15 minutes passing offline -> startup restore must promote synchronously before return.
  fakeNow += 15 * 60_000;
  const restarted = new AgentManager({
    clients: { codex: createTestAgentClient("codex") },
    registry: storage,
    logger,
    questionEscalationTimeoutMs: 60_000,
    now: () => fakeNow,
  });
  restarted.setQuestionEscalationNotifier(() => {});
  await restarted.restoreQuestionEscalationTimers();
  onTestFinished(async () => {
    await restarted.flushForShutdown();
  });

  const saved = (await storage.get(helper.id))?.questions?.find((item) => item.id === qid);
  expect(saved?.audience).toBe("owner");
  expect(saved?.escalatedToOwnerAt).toEqual(expect.any(String));
});

test("skips quota-paused supervisors, survives cyclic parent labels, and reports supervisor-answered withdraw clearly", async () => {
  const { root, storage, manager, toolFor } = await createEscalationFixture();
  const topSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Top Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const pausedSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Paused Supervisor" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: topSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: topSupervisor.id },
    },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: pausedSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: pausedSupervisor.id },
    },
  );
  const pausedLive = manager.getAgent(pausedSupervisor.id)!;
  pausedLive.config.quotaPausedAt = new Date().toISOString();
  const qid = randomUUID();
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "Skip paused mid-supervisor?",
    why: "Paused mid-supervisor should be skipped straight to topSupervisor.",
    recommendedDefault: "Yes",
  });
  expect(manager.getAgent(helper.id)?.questions?.find((q) => q.id === qid)?.reviewerAgentId).toBe(
    topSupervisor.id,
  );

  // Supervisor resolves -> helper attempting to withdraw gets accurate supervisor wording.
  await toolFor(topSupervisor.id, "update_questions").handler({
    mutation: { operation: "resolve", agentId: helper.id, id: qid, answer: "Yes" },
  });
  await expect(
    manager.mutateQuestions(helper.id, { operation: "withdraw", id: qid }),
  ).rejects.toThrow("A supervisor already answered this question.");

  // Cyclic parent labels between two paused agents terminate cleanly and route straight to owner.
  const a = await manager.createAgent({ provider: "codex", cwd: root, title: "A" }, undefined, {
    workspaceId: "wks-cycle",
  });
  const b = await manager.createAgent({ provider: "codex", cwd: root, title: "B" }, undefined, {
    workspaceId: "wks-cycle",
    createdByAgentId: a.id,
    labels: { [PARENT_AGENT_ID_LABEL]: a.id },
  });
  const aRec = (await storage.get(a.id))!;
  await storage.upsert({
    ...aRec,
    createdByAgentId: b.id,
    labels: { [PARENT_AGENT_ID_LABEL]: b.id },
  });
  manager.getAgent(a.id)!.createdByAgentId = b.id;
  manager.getAgent(a.id)!.config.quotaPausedAt = new Date().toISOString();

  const cycleQid = randomUUID();
  const cycleQuestions = await manager.mutateQuestions(b.id, {
    operation: "ask",
    id: cycleQid,
    question: "Cycle termination check?",
    why: "Must not loop forever.",
    recommendedDefault: "Stop",
  });
  expect(cycleQuestions.find((q) => q.id === cycleQid)?.audience).toBeUndefined();
});

test("transient escalation write failure retries with bounded backoff without restart or double-notification", async () => {
  const { root, storage, manager, notifications } = await createEscalationFixture({
    timeoutMs: 25,
    retryDelaysMs: [20, 40, 80],
  });
  const topSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Top Supervisor" },
    undefined,
    { workspaceId: "wks-retry" },
  );
  const midSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Mid Supervisor" },
    undefined,
    {
      workspaceId: "wks-retry",
      createdByAgentId: topSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: topSupervisor.id },
    },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-retry",
      createdByAgentId: midSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: midSupervisor.id },
    },
  );

  const originalEscalate = storage.escalateQuestion.bind(storage);
  let failures = 0;
  vi.spyOn(storage, "escalateQuestion").mockImplementation(async (agentId, input) => {
    if (failures === 0) {
      failures += 1;
      throw new Error("EIO: transient disk write failure");
    }
    return originalEscalate(agentId, input);
  });

  const qid = randomUUID();
  const supervisorNotified = waitForSupervisorQuestion(
    manager,
    notifications,
    qid,
    topSupervisor.id,
  );
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "Transient write failure recovery?",
    why: "Question must not be stranded after a single failed escalation write.",
    recommendedDefault: "Retry",
  });

  await supervisorNotified;
  expect(failures).toBe(1);
  expect(
    notifications.filter((n) => n.recipientId === topSupervisor.id && n.questionId === qid),
  ).toHaveLength(1);
});

test("synchronous notification failure followed by a failed fallback write binds retry to the new reviewer and reaches owner without duplicate delivery", async () => {
  const { root, storage, manager, notifications } = await createEscalationFixture({
    timeoutMs: 25,
    retryDelaysMs: [20, 40, 80],
  });
  const topSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Top Supervisor" },
    undefined,
    { workspaceId: "wks-r2s5" },
  );
  const midSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Mid Supervisor" },
    undefined,
    {
      workspaceId: "wks-r2s5",
      createdByAgentId: topSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: topSupervisor.id },
    },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-r2s5",
      createdByAgentId: midSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: midSupervisor.id },
    },
  );

  let topNotifyCalls = 0;
  manager.setQuestionEscalationNotifier(async (notification) => {
    if (notification.recipientId === topSupervisor.id) {
      topNotifyCalls += 1;
      throw new Error("Simulated synchronous top-supervisor delivery error");
    }
    notifications.push(notification);
  });

  const originalEscalate = storage.escalateQuestion.bind(storage);
  let fallbackFailures = 0;
  vi.spyOn(storage, "escalateQuestion").mockImplementation(async (agentId, input) => {
    if (input.reviewerAgentId === topSupervisor.id && fallbackFailures === 0) {
      fallbackFailures += 1;
      throw new Error("EIO: transient fallback write failure");
    }
    return originalEscalate(agentId, input);
  });

  const qid = randomUUID();
  const ownerNotified = waitForOwnerQuestion(manager, qid);
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qid,
    question: "fallback retry?",
    why: "Must not strand topSupervisor when notification throws and fallback write fails once.",
    recommendedDefault: "Escalate",
  });

  await ownerNotified;
  const question = manager.getAgent(helper.id)?.questions?.find((item) => item.id === qid);
  expect(question?.audience).toBe("owner");
  expect(question?.reviewerAgentId).toBeUndefined();
  expect(topNotifyCalls).toBe(1);
  expect(fallbackFailures).toBe(1);
  expect(
    notifications.filter((n) => n.recipientId === midSupervisor.id && n.questionId === qid),
  ).toHaveLength(1);
});

test("async supervisor notification failure schedules reviewer-bound retry when fallback write fails transiently", async () => {
  const { root, storage, manager } = await createEscalationFixture({
    timeoutMs: 600_000,
    retryDelaysMs: [20, 40, 80],
  });
  const topSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Top Supervisor" },
    undefined,
    { workspaceId: "wks-r3s5" },
  );
  const worker = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Worker" },
    undefined,
    {
      workspaceId: "wks-r3s5",
      createdByAgentId: topSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: topSupervisor.id },
    },
  );

  const qid = randomUUID();
  const ownerNotified = waitForOwnerQuestion(manager, qid);
  await manager.mutateQuestions(worker.id, {
    operation: "ask",
    id: qid,
    question: "async delivery failure?",
    why: "Rejected async dispatch receipt must schedule bounded retry if fallback write fails once.",
    recommendedDefault: "Escalate",
  });

  const originalEscalate = storage.escalateQuestion.bind(storage);
  let fallbackFailures = 0;
  vi.spyOn(storage, "escalateQuestion").mockImplementation(async (agentId, input) => {
    if (input.reviewerAgentId === topSupervisor.id && fallbackFailures === 0) {
      fallbackFailures += 1;
      throw new Error("EIO: transient async fallback write failure");
    }
    return originalEscalate(agentId, input);
  });

  // Simulate bootstrap async dispatch receipt rejection routing into handleSupervisorNotificationFailure.
  await expect(
    manager.handleSupervisorNotificationFailure(worker.id, qid, topSupervisor.id),
  ).resolves.toBeUndefined();
  expect(fallbackFailures).toBe(1);

  // Bounded 20ms retry promotes to owner promptly (well before the 10-minute normal timeout).
  await ownerNotified;
  const question = manager.getAgent(worker.id)?.questions?.find((item) => item.id === qid);
  expect(question?.audience).toBe("owner");
  expect(question?.reviewerAgentId).toBeUndefined();
});

test("bypasses supervisor interception for owner-engaged threads, auto-extract, option media, and explicit audience: owner", async () => {
  const { root, manager, notifications, toolFor } = await createEscalationFixture();
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const engagedChild = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Design Thread" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  // Owner has already chatted directly with engagedChild (sets live agent.lastUserMessageAt).
  for await (const _ of manager.streamAgent(engagedChild.id, "Let's design the sidebar", {
    clientMessageId: "owner-msg-1",
  })) {
    // consume stream
  }
  expect(manager.getAgent(engagedChild.id)?.lastUserMessageAt).toBeInstanceOf(Date);
  const qEngaged = randomUUID();
  await manager.mutateQuestions(engagedChild.id, {
    operation: "ask",
    id: qEngaged,
    question: "Which sidebar layout do you prefer?",
    why: "Direct owner design discussion.",
    recommendedDefault: "Option A",
  });
  expect(toAgentPayload(manager.getAgent(engagedChild.id)!).questions).toHaveLength(1);
  expect(toAgentPayload(manager.getAgent(engagedChild.id)!).triageQuestions).toBeUndefined();
  expect(notifications).toHaveLength(0);

  // Pure subagent (lastUserMessageAt === null): auto-extract, option media, and explicit audience: "owner" all bypass.
  const worker = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Pure Worker" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const qAuto = randomUUID();
  await manager.mutateQuestions(
    worker.id,
    {
      operation: "ask",
      id: qAuto,
      question: "Extracted prose question?",
      why: "Auto-extracted from assistant prose.",
      recommendedDefault: "Proceed",
    },
    { askedBy: AUTO_EXTRACT_ASKED_BY },
  );

  // Minimal 1x1 PNG on disk for option media freezing.
  const pngPath = join(root, "mock.png");
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0W8AAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(pngPath, tinyPng);
  const qMedia = randomUUID();
  await manager.mutateQuestions(worker.id, {
    operation: "ask",
    id: qMedia,
    question: "Pick a visual direction?",
    why: "Comparing mockups.",
    recommendedDefault: "Mock A",
    input: {
      kind: "choice",
      options: [
        { id: "a", label: "Mock A", media: [{ path: pngPath, caption: "A" }] },
        { id: "b", label: "Mock B" },
      ],
    },
    recommendedOptionIds: ["a"],
  });

  const qExplicit = randomUUID();
  await toolFor(worker.id, "update_questions").handler({
    mutation: {
      operation: "ask",
      id: qExplicit,
      question: "Authorize shipping tonight?",
      why: "Explicit owner authorization choice.",
      recommendedDefault: "Ship",
      audience: "owner",
    },
  });

  const workerPayload = toAgentPayload(manager.getAgent(worker.id)!);
  expect(workerPayload.triageQuestions).toBeUndefined();
  expect(workerPayload.questions?.map((q) => q.id)).toEqual([qAuto, qMedia, qExplicit]);
  expect(workerPayload.questions?.find((q) => q.id === qExplicit)?.audience).toBe("owner");
  expect(notifications).toHaveLength(0);

  // Supervisor resolve is strictly rejected on explicit-owner questions.
  await expect(
    toolFor(supervisor.id, "update_questions").handler({
      mutation: {
        operation: "resolve",
        agentId: worker.id,
        id: qExplicit,
        answer: "Ship",
      },
    }),
  ).rejects.toBeInstanceOf(QuestionError);

  // If a plain worker question enters supervisor triage and is later updated with option media, it immediately promotes to owner.
  const qLaterMedia = randomUUID();
  await manager.mutateQuestions(worker.id, {
    operation: "ask",
    id: qLaterMedia,
    question: "Need quick review?",
    why: "Starts as plain text.",
    recommendedDefault: "Yes",
  });
  expect(notifications).toHaveLength(1);
  await manager.mutateQuestions(worker.id, {
    operation: "update",
    id: qLaterMedia,
    input: {
      kind: "choice",
      options: [
        { id: "a", label: "Mock A", media: [{ path: pngPath }] },
        { id: "b", label: "Mock B" },
      ],
    },
    recommendedOptionIds: ["a"],
  });
  const afterUpdate = toAgentPayload(manager.getAgent(worker.id)!);
  expect(afterUpdate.triageQuestions).toBeUndefined();
  expect(afterUpdate.questions?.find((q) => q.id === qLaterMedia)?.audience).toBe("owner");
});

test("skips closed/retired parents and out-of-use providers straight to live ancestor or owner", async () => {
  const { root, manager, notifications } = await createEscalationFixture({
    isProviderOutOfUse: (provider) => provider === "claude",
  });
  const liveTop = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Live Coordinator" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const outOfUseMid = await manager.createAgent(
    { provider: "claude", cwd: root, title: "Disabled Provider Supervisor" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: liveTop.id,
      labels: { [PARENT_AGENT_ID_LABEL]: liveTop.id },
    },
  );
  const closedMid = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Retired Coordinator" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: outOfUseMid.id,
      labels: { [PARENT_AGENT_ID_LABEL]: outOfUseMid.id },
    },
  );
  await manager.closeAgent(closedMid.id);
  expect(manager.getAgent(closedMid.id)).toBeNull();

  const child = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Child Worker" },
    undefined,
    {
      workspaceId: "wks-2",
      createdByAgentId: closedMid.id,
      labels: { [PARENT_AGENT_ID_LABEL]: closedMid.id },
    },
  );

  const qid = randomUUID();
  await manager.mutateQuestions(child.id, {
    operation: "ask",
    id: qid,
    question: "Skip retired and out-of-use ancestors?",
    why: "Must land on liveTop without waking closedMid or outOfUseMid.",
    recommendedDefault: "Yes",
  });
  const q = manager.getAgent(child.id)?.questions?.find((item) => item.id === qid);
  expect(q?.audience).toBe("supervisor");
  expect(q?.reviewerAgentId).toBe(liveTop.id);
  expect(notifications).toHaveLength(1);
  expect(notifications[0]?.recipientId).toBe(liveTop.id);

  // Closing liveTop mid-flight immediately promotes to owner.
  await manager.closeAgent(liveTop.id);
  const promoted = manager.getAgent(child.id)?.questions?.find((item) => item.id === qid);
  expect(promoted?.audience).toBe("owner");
  expect(promoted?.escalatedToOwnerAt).toEqual(expect.any(String));
});

// A parent on a signed-out account cannot start a review turn, the same as one under a usage hold.
test("skips a parent whose account is signed out straight to the owner", async () => {
  const { root, manager, notifications } = await createEscalationFixture();
  const signedOut = new SignedOutAccounts({ file: null, logger });
  signedOut.reportTurnFailure("claude", "earlier-thread", null);
  manager.setSignedOutAccounts(signedOut);
  const parent = await manager.createAgent(
    { provider: "claude", cwd: root, title: "Signed-out Coordinator" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const child = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Child Worker" },
    undefined,
    {
      workspaceId: "wks-2",
      createdByAgentId: parent.id,
      labels: { [PARENT_AGENT_ID_LABEL]: parent.id },
    },
  );

  const qid = randomUUID();
  await manager.mutateQuestions(child.id, {
    operation: "ask",
    id: qid,
    question: "Wait for a signed-out parent?",
    why: "Its review prompt would only be deferred.",
    recommendedDefault: "No",
  });
  const question = manager.getAgent(child.id)?.questions?.find((item) => item.id === qid);
  // No audience means the question went straight to the owner.
  expect(question?.audience).toBeUndefined();
  expect(question?.reviewerAgentId).toBeUndefined();
  expect(notifications).toHaveLength(0);
});

test("mid-flight quota hold, turn failure, and supervisor turn completion without action fail open immediately", async () => {
  const { root, manager } = await createEscalationFixture({ timeoutMs: 60_000 });
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const worker = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Worker" },
    undefined,
    {
      workspaceId: "wks-2",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );

  // 1) Turn completed BEFORE markSupervisorQuestionDispatched does NOT falsely escalate.
  const q1 = randomUUID();
  await manager.mutateQuestions(worker.id, {
    operation: "ask",
    id: q1,
    question: "Wait until supervisor actually receives notification?",
    why: "Supervisor may be finishing an unrelated turn.",
    recommendedDefault: "Yes",
  });
  for await (const _ of manager.streamAgent(supervisor.id, "Unrelated work turn")) {
    // consume stream
  }
  expect(manager.getAgent(worker.id)?.questions?.find((q) => q.id === q1)?.audience).toBe(
    "supervisor",
  );

  // 2) Once dispatched, finishing a turn without calling resolve/escalate auto-promotes immediately!
  const ownerNotified1 = waitForOwnerQuestion(manager, q1);
  manager.markSupervisorQuestionDispatched(worker.id, q1, supervisor.id);
  for await (const _ of manager.streamAgent(supervisor.id, "Prose reply forgetting tool call")) {
    // consume stream
  }
  await ownerNotified1;
  expect(manager.getAgent(worker.id)?.questions?.find((q) => q.id === q1)?.audience).toBe("owner");

  // 3) Mid-flight turn failure (lifecycle = error) immediately promotes without waiting for timeout.
  const q2 = randomUUID();
  await manager.mutateQuestions(worker.id, {
    operation: "ask",
    id: q2,
    question: "Fail-open on supervisor error?",
    why: "Supervisor crashes mid-triage.",
    recommendedDefault: "Yes",
  });
  const ownerNotified2 = waitForOwnerQuestion(manager, q2);
  for await (const _ of manager.streamAgent(supervisor.id, "emit a turn failure")) {
    // consume stream
  }
  await ownerNotified2;
  expect(manager.getAgent(worker.id)?.questions?.find((q) => q.id === q2)?.audience).toBe("owner");

  // 4) Mid-flight usage limit stop (usageLimitHold) immediately promotes without waiting for timeout.
  const supervisor2 = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor 2" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const worker2 = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Worker 2" },
    undefined,
    {
      workspaceId: "wks-2",
      createdByAgentId: supervisor2.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor2.id },
    },
  );
  const q3 = randomUUID();
  await manager.mutateQuestions(worker2.id, {
    operation: "ask",
    id: q3,
    question: "Fail-open on supervisor quota pause?",
    why: "Supervisor hits usage limit mid-triage.",
    recommendedDefault: "Yes",
  });
  const ownerNotified3 = waitForOwnerQuestion(manager, q3);
  for await (const _ of manager.streamAgent(supervisor2.id, "emit a usage limit stop")) {
    // consume stream
  }
  await ownerNotified3;
  expect(manager.getAgent(worker2.id)?.questions?.find((q) => q.id === q3)?.audience).toBe("owner");
});

test("hard total wait cap skips extra hops, startup restore re-notifies live supervisor, and coarse fallback retry prevents orphaning", async () => {
  // 1) Total cap: 3-level chain with hop=50ms and totalCap=70ms promotes to owner by 70ms (not 100ms).
  const { root, storage, manager } = await createEscalationFixture({
    timeoutMs: 50,
    totalCapMs: 70,
    retryDelaysMs: [10, 15],
    fallbackRetryMs: 20,
  });
  const topSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Top Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const midSupervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Mid Supervisor" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: topSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: topSupervisor.id },
    },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-2",
      createdByAgentId: midSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: midSupervisor.id },
    },
  );

  // Inject 4 transient storage failures so fast backoff (2 attempts) exhausts and coarse fallback succeeds!
  let failuresRemaining = 4;
  const originalEscalate = storage.escalateQuestion.bind(storage);
  const escalateSpy = vi.spyOn(storage, "escalateQuestion").mockImplementation(async (...args) => {
    if (failuresRemaining > 0) {
      failuresRemaining -= 1;
      throw new Error("Transient disk I/O error");
    }
    return originalEscalate(...args);
  });

  const qCap = randomUUID();
  const ownerNotified = waitForOwnerQuestion(manager, qCap);
  await manager.mutateQuestions(helper.id, {
    operation: "ask",
    id: qCap,
    question: "Survive transient errors past fast backoff and honor total wait cap?",
    why: "Must never orphan in triageQuestions.",
    recommendedDefault: "Proceed",
  });
  await ownerNotified;
  expect(manager.getAgent(helper.id)?.questions?.find((q) => q.id === qCap)?.audience).toBe(
    "owner",
  );
  expect(failuresRemaining).toBe(0);
  escalateSpy.mockRestore();

  // 2) Startup restore re-notifies a live-eligible supervisor instead of silently idling until timeout.
  const qRestore = randomUUID();
  const longFixture = await createEscalationFixture({ timeoutMs: 180_000, totalCapMs: 300_000 });
  const liveSupervisor = await longFixture.manager.createAgent(
    { provider: "codex", cwd: longFixture.root, title: "Live Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const child = await longFixture.manager.createAgent(
    { provider: "codex", cwd: longFixture.root, title: "Child" },
    undefined,
    {
      workspaceId: "wks-2",
      createdByAgentId: liveSupervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: liveSupervisor.id },
    },
  );
  await longFixture.manager.mutateQuestions(child.id, {
    operation: "ask",
    id: qRestore,
    question: "Re-notify after daemon reboot?",
    why: "In-memory message lane was cleared by restart.",
    recommendedDefault: "Yes",
  });
  await longFixture.manager.flushForShutdown();

  const restartedNotifications: SupervisorQuestionNotification[] = [];
  const restarted = new AgentManager({
    clients: { codex: createTestAgentClient("codex") },
    registry: longFixture.storage,
    logger,
    questionEscalationTimeoutMs: 180_000,
    questionEscalationTotalCapMs: 300_000,
  });
  restarted.setQuestionEscalationNotifier((notification) => {
    restartedNotifications.push(notification);
  });
  await restarted.restoreQuestionEscalationTimers();
  onTestFinished(async () => {
    await restarted.flushForShutdown();
  });

  expect(restartedNotifications).toHaveLength(1);
  expect(restartedNotifications[0]?.recipientId).toBe(liveSupervisor.id);
  expect(restartedNotifications[0]?.questionId).toBe(qRestore);
});

test("a question leaving parent review by an owner-directed retry or a picture update reaches the owner once", async () => {
  const { root, manager } = await createEscalationFixture();
  const announced: string[] = [];
  manager.setQuestionAskedCallback(({ question }) => {
    announced.push(question.id);
  });
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Supervisor" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const helper = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Helper" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const ask = {
    operation: "ask" as const,
    question: "Which layout?",
    why: "Both work.",
    recommendedDefault: "Left",
  };
  const retried = randomUUID();
  await manager.mutateQuestions(helper.id, { ...ask, id: retried });
  expect((await manager.readQuestions(helper.id))[0]?.audience).toBe("supervisor");
  expect(announced).toEqual([]);

  // The same ask again, now asking for the owner: the question goes to the owner, announced once.
  await manager.mutateQuestions(helper.id, { ...ask, id: retried, audience: "owner" });
  await manager.mutateQuestions(helper.id, { ...ask, id: retried, audience: "owner" });
  const promoted = (await manager.readQuestions(helper.id)).find((item) => item.id === retried);
  expect(promoted?.audience).toBe("owner");
  expect(promoted?.reviewerAgentId).toBeUndefined();
  expect(announced).toEqual([retried]);

  // Adding pictures to options promotes the question; the owner is told then.
  const pictured = randomUUID();
  await manager.mutateQuestions(helper.id, { ...ask, id: pictured });
  const image = join(root, "left.png");
  await writeFile(
    image,
    Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]),
  );
  await manager.mutateQuestions(helper.id, {
    operation: "update",
    id: pictured,
    input: {
      kind: "choice",
      options: [
        { id: "left", label: "Left", media: [{ path: image }] },
        { id: "right", label: "Right" },
      ],
    },
    recommendedOptionIds: ["left"],
  });
  const updated = (await manager.readQuestions(helper.id)).find((item) => item.id === pictured);
  expect(updated?.audience).toBe("owner");
  expect(announced).toEqual([retried, pictured]);
});

test("a parent named only by a label an agent can write never reviews the thread's questions", async () => {
  const { root, manager } = await createEscalationFixture();
  const reviewer = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Would-be reviewer" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const thread = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Labelled thread" },
    undefined,
    { workspaceId: "wks-1", labels: { [PARENT_AGENT_ID_LABEL]: reviewer.id } },
  );
  const qid = randomUUID();
  await manager.mutateQuestions(thread.id, {
    operation: "ask",
    id: qid,
    question: "Proceed?",
    why: "Needs a decision.",
    recommendedDefault: "Yes",
  });
  const saved = (await manager.readQuestions(thread.id)).find((item) => item.id === qid);
  expect(saved?.audience).not.toBe("supervisor");
  expect(saved?.reviewerAgentId).toBeUndefined();
});

test("a parent's answer to a closed child is saved, queued and reported as done", async () => {
  const { root, manager, toolFor, queuedAnswers } = await createEscalationFixture();
  const supervisor = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Parent" },
    undefined,
    { workspaceId: "wks-1" },
  );
  const child = await manager.createAgent(
    { provider: "codex", cwd: root, title: "Closed child" },
    undefined,
    {
      workspaceId: "wks-1",
      createdByAgentId: supervisor.id,
      labels: { [PARENT_AGENT_ID_LABEL]: supervisor.id },
    },
  );
  const qid = randomUUID();
  await manager.mutateQuestions(child.id, {
    operation: "ask",
    id: qid,
    question: "Which port?",
    why: "Routing detail.",
    recommendedDefault: "8080",
  });
  await manager.closeAgent(child.id);
  await toolFor(supervisor.id, "update_questions").handler({
    mutation: { operation: "resolve", agentId: child.id, id: qid, answer: "8080" },
  });
  expect(queuedAnswers.map((item) => item.questionId)).toEqual([qid]);
});
