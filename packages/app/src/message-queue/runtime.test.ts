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
    subscribeConnectionStatus: (listener: () => void) => {
      connectionListeners.push(listener);
      return () => {};
    },
  };
  const connectionListeners: Array<() => void> = [];
  const setConnected = (connected: boolean) => {
    client.isConnected = connected;
    for (const listener of connectionListeners) listener();
  };
  return { requests, setConnected, client: client as unknown as DaemonClient };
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
    // The host confirms the subscription.
    await vi.advanceTimersByTimeAsync(0);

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

  test("subscribes again when a queue is released offline and watched after a reconnect", async () => {
    const daemon = fakeDaemon();
    const unmount = mountMessageQueueClient(SERVER_ID, daemon.client);
    const release = watchSharedQueue(SERVER_ID, AGENT_ID, () => {});
    await vi.advanceTimersByTimeAsync(0);

    // The connection drops, the watching effect cleans up, and the host is back within the grace
    // period; the new connection holds no subscription for the queue.
    daemon.setConnected(false);
    release();
    await vi.advanceTimersByTimeAsync(500);
    daemon.setConnected(true);
    const releaseAgain = watchSharedQueue(SERVER_ID, AGENT_ID, () => {});
    await vi.advanceTimersByTimeAsync(10_000);

    expect(daemon.requests).toEqual([
      { agentId: AGENT_ID, subscribed: true },
      { agentId: AGENT_ID, subscribed: true },
    ]);
    releaseAgain();
    unmount();
  });
});
