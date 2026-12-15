import { expect, test, vi } from "vitest";
import type { AgentStorage } from "./agent/agent-storage.js";
import {
  homeRemainingSeenByOwner,
  startAccountOrderHost,
  timelineOrder,
} from "./test-utils/account-order-host.js";

// Scheduled runs do not follow the account order yet; they hold on quota as before.
test("isolated Host admits the queued turn on Studio", async () => {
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
    await browser.mutateMessageQueue(agent.id, {
      kind: "enqueue",
      operationId: "fixture-enqueue",
      messageId: "fixture-message",
      text: "Continue the fixture task.",
      attachments: [],
    });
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
});
