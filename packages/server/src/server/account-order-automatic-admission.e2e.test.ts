import { expect, test, vi } from "vitest";
import type { AgentStorage } from "./agent/agent-storage.js";
import {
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
