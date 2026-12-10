import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { mountMessageQueueClient, watchSharedQueue } from "./runtime";

vi.mock("./outbox-notifications", () => ({
  notifyOutboxChange: () => {},
  watchOutboxChanges: () => () => {},
}));

const SERVER_ID = "server-1";
const AGENT_ID = "agent-1";

function fakeDaemon() {
  const requests: { agentId: string; subscribed: boolean }[] = [];
  const client = {
    isConnected: true,
    getLastServerInfoMessage: () => ({ features: { durableMessageQueue: true } }),
    subscribeMessageQueue: async (input: { agentId: string; subscribed: boolean }) => {
      requests.push(input);
      return { snapshot: { agentId: input.agentId, revision: 1, paused: false, items: [] } };
    },
    on: () => () => {},
    subscribeConnectionStatus: () => () => {},
  };
  return { requests, client: client as unknown as DaemonClient };
}

describe("watching a shared queue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("keeps the subscription when a queue is released and watched again at once", async () => {
    const daemon = fakeDaemon();
    const unmount = mountMessageQueueClient(SERVER_ID, daemon.client);
    const onError = vi.fn();
    const release = watchSharedQueue(SERVER_ID, AGENT_ID, onError);
    expect(daemon.requests).toEqual([{ agentId: AGENT_ID, subscribed: true }]);

    // An effect whose id list changed releases every queue and takes them all again.
    release();
    const releaseAgain = watchSharedQueue(SERVER_ID, AGENT_ID, onError);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(daemon.requests).toEqual([{ agentId: AGENT_ID, subscribed: true }]);

    releaseAgain();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(daemon.requests).toEqual([
      { agentId: AGENT_ID, subscribed: true },
      { agentId: AGENT_ID, subscribed: false },
    ]);
    expect(onError).not.toHaveBeenCalled();
    unmount();
  });
});
