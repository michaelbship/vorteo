import { expect, test, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/daemon-client";
import {
  ACCOUNT_ORDER_FIXTURE_MODEL,
  startAccountOrderHost,
} from "./test-utils/account-order-host.js";

type Status = Awaited<ReturnType<DaemonClient["getAccountOrderStatus"]>>;

/** The status read uses the daemon's cached usage, so wait until it names an account with room. */
async function measuredStatus(browser: DaemonClient): Promise<Status> {
  let status: Status | undefined;
  await vi.waitFor(
    async () => {
      status = await browser.getAccountOrderStatus(ACCOUNT_ORDER_FIXTURE_MODEL);
      expect(status.now).not.toBeNull();
    },
    { timeout: 5000 },
  );
  return status!;
}

const names = (status: Status) => status.rows.map((row) => row.providerId).slice(0, 3);

test("isolated Host follows the Settings account order after the owner reorders it", async () => {
  const fixture = await startAccountOrderHost({ spare: {} });
  const { host, browser, agent, quota } = fixture;
  try {
    const manager = host.daemon.agentManager;
    // Spare is an ordinary subscription here, so either Studio or Spare could take the thread.
    quota.spareExtraUsage = "Disabled";
    quota.homeRemaining = 0;
    await browser.listProviderUsage();
    const before = await measuredStatus(browser);
    console.log(
      `[before] order ${names(before).join(", ")}; now ${before.now}, next ${before.next}`,
    );
    expect(names(before)).toEqual(["claude", "claude-studio", "claude-spare"]);
    // Home is out, so Studio is where a thread goes now.
    expect(before.now).toBe("claude-studio");

    // The owner moves Spare above Studio in Settings; the coordinator projects the new orders.
    await browser.patchDaemonConfig({
      providers: { "claude-spare": { order: 0.01 }, "claude-studio": { order: 0.02 } },
    });
    const after = await measuredStatus(browser);
    console.log(
      `[after reorder] order ${names(after).join(", ")}; now ${after.now}, next ${after.next}`,
    );
    expect(names(after)).toEqual(["claude", "claude-spare", "claude-studio"]);
    expect(after.now).toBe("claude-spare");

    await browser.mutateMessageQueue(agent.id, {
      kind: "enqueue",
      operationId: "fixture-enqueue",
      messageId: "fixture-message",
      text: "Continue the fixture task.",
      attachments: [],
    });
    await vi.waitFor(() => expect(manager.getAgent(agent.id)?.provider).toBe("claude-spare"), {
      timeout: 3500,
    });
    const reason = (await host.daemon.agentStorage.get(agent.id))?.journal?.at(-1)?.text;
    console.log(`[moved] ${reason}`);
  } finally {
    await fixture.close();
  }
});
