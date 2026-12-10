import { expect, test, vi } from "vitest";
import type { AgentPromptInput } from "./agent/agent-sdk-types.js";
import { UsageLimitResumeService } from "./agent/usage-limit/resume-service.js";
import { ScheduleService } from "./schedule/service.js";
import {
  ACCOUNT_ORDER_FIXTURE_MODEL,
  startAccountOrderHost,
  timelineOrder,
} from "./test-utils/account-order-host.js";

function promptText(prompt: AgentPromptInput): string {
  return typeof prompt === "string" ? prompt : JSON.stringify(prompt);
}

test("isolated Host asks once for three threads held at the end of the order", async () => {
  const startResumes = vi
    .spyOn(UsageLimitResumeService.prototype, "start")
    .mockImplementation(() => undefined);
  const startSchedules = vi.spyOn(ScheduleService.prototype, "start");
  const spareTurns: string[] = [];
  const fixture = await startAccountOrderHost({
    afterLast: "ask",
    spare: { onStartTurn: (prompt) => spareTurns.push(promptText(prompt)) },
  });
  const { host, browser, agent: queued, quota, workspace } = fixture;
  try {
    const manager = host.daemon.agentManager;
    const storage = host.daemon.agentStorage;
    const newThread = (title: string) =>
      browser.createAgent({
        provider: "claude",
        cwd: workspace,
        title,
        modeId: "default",
        model: ACCOUNT_ORDER_FIXTURE_MODEL,
      });
    const scheduled = await newThread("Fixture scheduled thread");
    const stopped = await newThread("Fixture stopped thread");
    quota.studioRemaining = 0;

    await browser.sendMessage(stopped.id, "Emit a usage limit stop");
    await vi.waitFor(
      async () => {
        expect((await storage.get(stopped.id))?.config?.usageLimitHold).toBeDefined();
        expect(manager.hasInFlightRun(stopped.id)).toBe(false);
      },
      { timeout: 3500 },
    );
    quota.homeRemaining = 0;
    console.log(
      "[fixture quota] Home 0%, Studio 0%; Spare (paid, extra usage on) is last in the order.",
    );

    await browser.mutateMessageQueue(queued.id, {
      kind: "enqueue",
      operationId: "fixture-enqueue",
      messageId: "fixture-message",
      text: "Continue the queued fixture task.",
      attachments: [],
    });
    await browser.scheduleCreate({
      prompt: "Continue the scheduled fixture task.",
      cadence: { type: "cron", expression: "0 * * * *", timezone: "UTC" },
      target: { type: "agent", agentId: scheduled.id },
      maxRuns: 1,
      runOnCreate: true,
    });
    const resumes = startResumes.mock.contexts[0];
    if (!resumes) throw new Error("The daemon did not start its usage-limit resume pass");
    await resumes.tick();

    const ids = [queued.id, scheduled.id, stopped.id];
    const openQuestions = async () =>
      (await storage.list()).flatMap((record) =>
        (record.questions ?? [])
          .filter((question) => question.status === "open")
          .map((question) => ({ agentId: record.id, question })),
      );
    await vi.waitFor(
      async () => {
        const open = await openQuestions();
        expect(open).toHaveLength(1);
        expect(open[0]?.question.why).toContain("3 threads are held");
      },
      { timeout: 5000 },
    );
    const [{ agentId: anchor, question }] = await openQuestions();
    console.log(`[one shared question] ${question.question} ${question.why}`);
    expect(spareTurns).toEqual([]);
    for (const id of ids) expect(manager.getAgent(id)?.provider ?? "claude").toBe("claude");

    await browser.answerAgentQuestion(anchor, question.id, "Use Spare for these threads", {
      optionIds: ["use:claude-spare"],
      source: "option",
    });
    console.log("[owner answer] Use Spare for these threads");
    await vi.waitFor(
      () => {
        for (const id of ids) expect(manager.getAgent(id)?.provider).toBe("claude-spare");
        expect(spareTurns).toHaveLength(3);
      },
      { timeout: 5000 },
    );
    for (const id of ids) await manager.waitForAgentEvent(id);
    await manager.flush();
    // Later passes and rechecks send nothing more.
    await resumes.tick();
    startSchedules.mock.contexts[0]?.notifyQuotaRecovered();
    await manager.flush();
    expect(spareTurns).toHaveLength(3);
    expect((await openQuestions()).length).toBe(0);

    for (const id of ids) {
      const record = await storage.get(id);
      const reason = record?.journal?.find(({ text }) => text.includes("owner chose Spare"))?.text;
      expect(reason).toBeDefined();
      // Each thread's reply on Spare follows its move marker once its turn finishes.
      await vi.waitFor(
        async () => {
          const { markerIndex, replyIndex } = await timelineOrder(browser, id);
          expect(markerIndex).toBeGreaterThanOrEqual(0);
          expect(replyIndex).toBeGreaterThan(markerIndex);
        },
        { timeout: 5000 },
      );
      console.log(`[${record?.title}] ${reason}`);
    }
    console.log(`[Spare turns, once each] ${spareTurns.length}`);
    expect(spareTurns).toHaveLength(3);
  } finally {
    for (const turn of spareTurns) console.log(`[Spare turn] ${turn.slice(0, 120)}`);
    await fixture.close();
  }
});

test("isolated Host moves nothing on a late answer after the account came back", async () => {
  const spareTurns: string[] = [];
  const fixture = await startAccountOrderHost({
    afterLast: "ask",
    spare: { onStartTurn: (prompt) => spareTurns.push(promptText(prompt)) },
  });
  const { host, browser, agent: queued, quota, workspace } = fixture;
  try {
    const manager = host.daemon.agentManager;
    const storage = host.daemon.agentStorage;
    const openQuestions = async () =>
      (await storage.list()).flatMap((record) =>
        (record.questions ?? [])
          .filter((question) => question.status === "open")
          .map((question) => ({ agentId: record.id, question })),
      );
    const enqueue = (agentId: string, id: string) =>
      browser.mutateMessageQueue(agentId, {
        kind: "enqueue",
        operationId: `enqueue-${id}`,
        messageId: `message-${id}`,
        text: "Continue the queued fixture task.",
        attachments: [],
      });

    // Episode 1: Home and Studio are out; the queued thread is held and one question is asked.
    quota.homeRemaining = 0;
    quota.studioRemaining = 0;
    await enqueue(queued.id, "first");
    await vi.waitFor(async () => expect(await openQuestions()).toHaveLength(1), { timeout: 5000 });
    const [{ agentId: anchor, question: first }] = await openQuestions();
    console.log(`[episode 1] ${first.why}`);

    // Home resets and the thread can continue there. The owner answers the old question late.
    quota.homeRemaining = 60;
    console.log("[fixture quota] Home is back to 60%. The owner answers: Use Spare.");
    await browser.answerAgentQuestion(anchor, first.id, "Use Spare for these threads", {
      optionIds: ["use:claude-spare"],
      source: "option",
    });
    await manager.flush();
    expect(manager.getAgent(queued.id)?.provider ?? "claude").toBe("claude");
    expect(spareTurns).toEqual([]);
    const journal = (await storage.get(queued.id))?.journal ?? [];
    expect(journal.some(({ text }) => text.includes("owner chose Spare"))).toBe(false);
    console.log("[late answer] nothing moved; the thread stays on Home");

    // Episode 2: Home runs out again. A new thread is held and gets a new question of its own.
    quota.homeRemaining = 0;
    const second = await browser.createAgent({
      provider: "claude",
      cwd: workspace,
      title: "Fixture second episode",
      modeId: "default",
      model: ACCOUNT_ORDER_FIXTURE_MODEL,
    });
    await enqueue(second.id, "second");
    await vi.waitFor(
      async () => {
        const open = await openQuestions();
        expect(open).toHaveLength(1);
        expect(open[0]?.question.id).not.toBe(first.id);
      },
      { timeout: 5000 },
    );
    const [{ question: next }] = await openQuestions();
    console.log(`[episode 2] a new question: ${next.why}`);
    expect(spareTurns).toEqual([]);
  } finally {
    await fixture.close();
  }
});
