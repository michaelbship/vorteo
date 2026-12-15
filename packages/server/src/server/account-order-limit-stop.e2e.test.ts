import { expect, test, vi } from "vitest";
import type { AgentPromptInput } from "./agent/agent-sdk-types.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import { UsageLimitResumeService } from "./agent/usage-limit/resume-service.js";
import { startAccountOrderHost, timelineOrder } from "./test-utils/account-order-host.js";

function promptText(prompt: AgentPromptInput): string {
  return typeof prompt === "string" ? prompt : JSON.stringify(prompt);
}

test.each(["loaded", "closed"] as const)(
  "isolated Host continues a %s limit-stopped thread once on Studio",
  async (state) => {
    // The daemon's own resume pass runs every minute; the fixture runs that same pass on demand.
    const startResumes = vi
      .spyOn(UsageLimitResumeService.prototype, "start")
      .mockImplementation(() => undefined);
    const studioPrompts: string[] = [];
    let readBeforeReply: (() => ReturnType<AgentStorage["get"]>) | undefined;
    let recordBeforeReply: ReturnType<AgentStorage["get"]> | undefined;
    const fixture = await startAccountOrderHost({
      studio: {
        onStartTurn: (prompt) => {
          studioPrompts.push(promptText(prompt));
          recordBeforeReply ??= readBeforeReply?.();
        },
      },
    });
    const { host, browser, agent, quota } = fixture;
    try {
      const manager = host.daemon.agentManager;
      const storage = host.daemon.agentStorage;
      readBeforeReply = () => storage.get(agent.id);
      await browser.sendMessage(agent.id, "Emit a usage limit stop");
      await vi.waitFor(
        async () => {
          const stored = await storage.get(agent.id);
          expect(stored?.config?.usageLimitHold?.stoppedAt).toBeTruthy();
          expect(manager.hasInFlightRun(agent.id)).toBe(false);
        },
        { timeout: 3500 },
      );
      console.log("[fixture stop] Home's turn stopped at its usage limit; the stop is saved.");

      const resumes = startResumes.mock.contexts[0];
      if (!resumes) throw new Error("The daemon did not start its usage-limit resume pass");
      if (state === "closed") {
        // Unloaded with no room on Studio: passes check the saved record and load nothing.
        quota.studioRemaining = 0;
        await manager.closeAgent(agent.id);
        await manager.flush();
        expect(manager.getAgent(agent.id)).toBeNull();
        await resumes.tick();
        await resumes.tick();
        expect(manager.getAgent(agent.id)).toBeNull();
        expect(studioPrompts).toEqual([]);
        console.log("[fixture] Thread unloaded; Studio empty, so the passes loaded nothing.");
        quota.studioRemaining = 30;
        console.log("[fixture quota] Studio: 0% → 30% remaining.");
      }
      // Two passes back to back: the second must not send another continuation.
      await resumes.tick();
      await resumes.tick();
      await vi.waitFor(
        () => {
          expect(manager.getAgent(agent.id)?.provider).toBe("claude-studio");
          expect(studioPrompts).toHaveLength(1);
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
      expect(studioPrompts[0]).toContain("moved this thread to the next account");

      await manager.waitForAgentEvent(agent.id);
      await manager.flush();
      await resumes.tick();
      await manager.flush();
      expect(studioPrompts).toHaveLength(1);
      expect((await storage.get(agent.id))?.config?.usageLimitHold).toBeUndefined();
      const { markerIndex, replyIndex, reply } = await timelineOrder(browser, agent.id);
      expect(markerIndex).toBeGreaterThanOrEqual(0);
      expect(replyIndex).toBeGreaterThan(markerIndex);
      if (reply?.type !== "assistant_message") throw new Error("Missing synthetic reply");
      console.log(`[simulated Studio reply, sent once] ${reply.text}`);
    } finally {
      await fixture.close();
    }
  },
);

test("isolated Host loads a closed stopped thread once per stop when the move is refused", async () => {
  const startResumes = vi
    .spyOn(UsageLimitResumeService.prototype, "start")
    .mockImplementation(() => undefined);
  const studioPrompts: string[] = [];
  const fixture = await startAccountOrderHost({
    studio: { onStartTurn: (prompt) => studioPrompts.push(promptText(prompt)) },
  });
  const { host, browser, agent } = fixture;
  try {
    const manager = host.daemon.agentManager;
    const storage = host.daemon.agentStorage;
    await browser.sendMessage(agent.id, "Emit a usage limit stop");
    await vi.waitFor(
      async () => {
        expect((await storage.get(agent.id))?.config?.usageLimitHold).toBeDefined();
        expect(manager.hasInFlightRun(agent.id)).toBe(false);
      },
      { timeout: 3500 },
    );
    await manager.closeAgent(agent.id);
    await manager.flush();
    // Studio has room, so the saved record is a real candidate; the switch itself is refused.
    vi.spyOn(manager, "validateProfileSwitchSettings").mockRejectedValue(
      new Error("Incompatible target: fixture refusal"),
    );
    const resumes = startResumes.mock.contexts[0];
    if (!resumes) throw new Error("The daemon did not start its usage-limit resume pass");

    await resumes.tick();
    expect(manager.getAgent(agent.id)?.provider).toBe("claude");
    await manager.closeAgent(agent.id);
    await manager.flush();
    await resumes.tick();
    await resumes.tick();

    expect(manager.getAgent(agent.id)).toBeNull();
    expect(studioPrompts).toEqual([]);
    const stored = await storage.get(agent.id);
    expect(stored?.provider).toBe("claude");
    // The stop stays saved for its ordinary reset-time continuation.
    expect(stored?.config?.usageLimitHold?.releasedAt).toBeUndefined();
    console.log(
      "[fixture] Refused move: the closed thread loaded once for this stop, then stayed closed.",
    );
  } finally {
    await fixture.close();
  }
});
