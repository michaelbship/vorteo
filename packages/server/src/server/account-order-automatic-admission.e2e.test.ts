import { expect, test, vi } from "vitest";
import type { AgentStorage, StoredAgentRecord } from "./agent/agent-storage.js";
import { ScheduleService } from "./schedule/service.js";
import {
  ACCOUNT_ORDER_FIXTURE_MODEL,
  homeRemainingSeenByOwner,
  startAccountOrderHost,
  timelineOrder,
} from "./test-utils/account-order-host.js";

test.each(["queued", "scheduled"] as const)(
  "isolated Host admits the %s turn on Studio",
  async (kind) => {
    let readBeforeReply: (() => ReturnType<AgentStorage["get"]>) | undefined;
    let recordBeforeReply: ReturnType<AgentStorage["get"]> | undefined;
    const fixture = await startAccountOrderHost({
      studio: {
        onStartTurn: () => {
          recordBeforeReply = readBeforeReply?.();
        },
      },
    });
    const { host, browser, agent, quota } = fixture;
    try {
      expect(await homeRemainingSeenByOwner(browser)).toBe(5);
      quota.homeRemaining = 0;
      expect(await homeRemainingSeenByOwner(browser)).toBe(0);
      console.log("[fixture quota] Home: 5% → 0% remaining. Studio: 30% remaining.");

      const manager = host.daemon.agentManager;
      const storage = host.daemon.agentStorage;
      readBeforeReply = () => storage.get(agent.id);
      if (kind === "queued") {
        await browser.mutateMessageQueue(agent.id, {
          kind: "enqueue",
          operationId: "fixture-enqueue",
          messageId: "fixture-message",
          text: "Continue the fixture task.",
          attachments: [],
        });
      } else {
        // A closed thread proves the schedule path covers restored threads too.
        await manager.closeAgent(agent.id);
        await manager.flush();
        expect(manager.getAgent(agent.id)).toBeNull();
        await browser.scheduleCreate({
          prompt: "Continue the fixture task.",
          cadence: { type: "cron", expression: "0 * * * *", timezone: "UTC" },
          target: { type: "agent", agentId: agent.id },
          maxRuns: 1,
          runOnCreate: true,
        });
      }
      await vi.waitFor(
        () => {
          expect(manager.getAgent(agent.id)?.provider).toBe("claude-studio");
          expect(recordBeforeReply).toBeInstanceOf(Promise);
        },
        { timeout: 3500 },
      );
      const switched = await recordBeforeReply;
      expect(switched).toMatchObject({
        provider: "claude-studio",
        profileSwitches: [
          {
            marker: {
              reason: "auto",
              from: { provider: "claude" },
              to: { provider: "claude-studio" },
            },
          },
        ],
      });
      const reason = switched?.journal?.at(-1)?.text;
      expect(reason).toContain("Home reached its usage limit");
      console.log(`[actual switch record, synthetic accounts] ${reason}`);

      await manager.waitForAgentEvent(agent.id);
      await manager.flush();
      const { markerIndex, replyIndex, reply } = await timelineOrder(browser, agent.id);
      expect(markerIndex).toBeGreaterThanOrEqual(0);
      expect(replyIndex).toBeGreaterThan(markerIndex);
      if (reply?.type !== "assistant_message") throw new Error("Missing synthetic reply");
      console.log(`[simulated Studio reply] ${reply.text}`);
    } finally {
      await fixture.close();
    }
  },
);

test("isolated Host moves a schedule already held on a closed thread once Studio has room", async () => {
  // Calls through; the test reads the daemon's schedule service from the recorded call.
  const startSchedules = vi.spyOn(ScheduleService.prototype, "start");
  let readBeforeReply: (() => ReturnType<AgentStorage["get"]>) | undefined;
  let recordBeforeReply: ReturnType<AgentStorage["get"]> | undefined;
  const fixture = await startAccountOrderHost({
    studio: {
      onStartTurn: () => {
        recordBeforeReply ??= readBeforeReply?.();
      },
    },
  });
  const { host, browser, agent, quota } = fixture;
  try {
    const manager = host.daemon.agentManager;
    const storage = host.daemon.agentStorage;
    readBeforeReply = () => storage.get(agent.id);
    quota.homeRemaining = 0;
    quota.studioRemaining = 0;
    await manager.closeAgent(agent.id);
    await manager.flush();
    const created = await browser.scheduleCreate({
      prompt: "Continue the fixture task.",
      cadence: { type: "cron", expression: "0 * * * *", timezone: "UTC" },
      target: { type: "agent", agentId: agent.id },
      maxRuns: 1,
      runOnCreate: true,
    });
    const scheduleId = created.schedule?.id;
    if (!scheduleId) throw new Error(created.error ?? "The schedule was not created");
    await vi.waitFor(
      async () => {
        const held = (await browser.scheduleInspect({ id: scheduleId })).schedule;
        expect(held?.quotaState?.state).toBe("held");
      },
      { timeout: 3500 },
    );
    expect(manager.getAgent(agent.id)).toBeNull();
    console.log(
      "[fixture] Home and Studio both empty: the schedule is held and the thread stays closed.",
    );

    quota.studioRemaining = 30;
    console.log("[fixture quota] Studio: 0% → 30% remaining.");
    const schedules = startSchedules.mock.contexts[0];
    if (!schedules) throw new Error("The daemon did not start its schedule service");
    // Skips the 30-second hold recheck wait; the recheck itself is the daemon's own.
    schedules.notifyQuotaRecovered();
    await vi.waitFor(
      () => {
        expect(manager.getAgent(agent.id)?.provider).toBe("claude-studio");
        expect(recordBeforeReply).toBeInstanceOf(Promise);
      },
      { timeout: 3500 },
    );
    const reason = (await recordBeforeReply)?.journal?.at(-1)?.text;
    expect(reason).toContain("Home reached its usage limit");
    console.log(`[actual switch record, synthetic accounts] ${reason}`);
    await manager.waitForAgentEvent(agent.id);
    await manager.flush();
    const { markerIndex, replyIndex, reply } = await timelineOrder(browser, agent.id);
    expect(replyIndex).toBeGreaterThan(markerIndex);
    expect(markerIndex).toBeGreaterThanOrEqual(0);
    if (reply?.type !== "assistant_message") throw new Error("Missing synthetic reply");
    console.log(`[simulated Studio reply] ${reply.text}`);
  } finally {
    await fixture.close();
  }
});

test("isolated Host starts a new scheduled thread on Studio when Home is at its limit", async () => {
  let readBeforeReply: (() => Promise<StoredAgentRecord[]>) | undefined;
  let recordsBeforeReply: Promise<StoredAgentRecord[]> | undefined;
  const fixture = await startAccountOrderHost({
    studio: {
      onStartTurn: () => {
        recordsBeforeReply ??= readBeforeReply?.();
      },
    },
  });
  const { host, browser, quota, workspace } = fixture;
  try {
    const storage = host.daemon.agentStorage;
    readBeforeReply = () => storage.list();
    quota.homeRemaining = 0;
    console.log("[fixture quota] Home: 0% remaining. Studio: 30% remaining.");
    const created = await browser.scheduleCreate({
      prompt: "Start the fixture task.",
      cadence: { type: "cron", expression: "0 * * * *", timezone: "UTC" },
      target: {
        type: "new-agent",
        config: { provider: "claude", model: ACCOUNT_ORDER_FIXTURE_MODEL, cwd: workspace },
      },
      maxRuns: 1,
      runOnCreate: true,
    });
    const scheduleId = created.schedule?.id;
    if (!scheduleId) throw new Error(created.error ?? "The schedule was not created");
    await vi.waitFor(() => expect(recordsBeforeReply).toBeInstanceOf(Promise), {
      timeout: 5000,
    });
    const started = (await recordsBeforeReply)?.find(
      (record) => record.labels["paseo.schedule-id"] === scheduleId,
    );
    expect(started?.provider).toBe("claude-studio");
    const reason = started?.journal?.at(-1)?.text;
    expect(reason).toContain("Vorteo started this scheduled thread on Studio");
    expect(reason).toContain("Home reached its usage limit");
    console.log(`[actual journal record before the first turn, synthetic accounts] ${reason}`);
    // Let the run settle before the fixture's folder is removed.
    await vi.waitFor(
      async () => {
        const runs = (await browser.scheduleInspect({ id: scheduleId })).schedule?.runs ?? [];
        expect(runs.length).toBeGreaterThan(0);
        expect(runs.every((run) => run.status !== "running")).toBe(true);
      },
      { timeout: 5000 },
    );
    await host.daemon.agentManager.flush();
  } finally {
    await fixture.close();
  }
});
