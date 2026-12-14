// @vitest-environment jsdom
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { ProviderResetView } from "@getpaseo/protocol/provider-reset";
import { afterEach, expect, test, vi } from "vitest";
import { fetchQueryOptions } from "@/data/query";
import { providerResetQueryOptions } from "@/provider-usage/reset-query";
import { pollingInterval, startPolling } from "./polling";

const MINUTE = 60_000;

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}

afterEach(() => {
  // Later files in this worker share the module: leave it visible and active.
  setVisibility("visible");
  window.dispatchEvent(new Event("pointerdown"));
  Reflect.deleteProperty(document, "visibilityState");
});

test("polls pause while hidden, slow while idle, and refetch on return", async () => {
  vi.useFakeTimers();
  const reads: number[] = [];
  const client = new QueryClient();
  const observer = new QueryObserver(
    client,
    fetchQueryOptions(
      providerResetQueryOptions({
        serverId: "host",
        providerId: "codex",
        clientGeneration: 1,
        enabled: true,
        poll: true,
        client: {
          async readProviderReset(providerId) {
            reads.push(Date.now());
            const view: ProviderResetView = {
              providerId,
              fetchedAt: new Date().toISOString(),
              snapshot: {
                status: "available",
                accountId: providerId,
                accountLabel: null,
                availableCount: 1,
                credits: null,
              },
              canRedeem: true,
              operation: null,
            };
            return { requestId: providerId, view };
          },
        },
      }),
    ),
  );
  const stopQuery = observer.subscribe(() => {});
  let installationReads = 0;
  const stopInstallation = startPolling(() => installationReads++, {
    activeMs: 5000,
    idleMs: MINUTE,
  });
  // Start from a known state with this file's clock.
  setVisibility("hidden");
  setVisibility("visible");
  await vi.advanceTimersByTimeAsync(0);
  reads.length = 0;
  installationReads = 0;

  setVisibility("hidden");
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect({ reads: reads.length, installationReads }).toEqual({ reads: 0, installationReads: 0 });

  setVisibility("visible");
  await vi.advanceTimersByTimeAsync(0);
  expect({ reads: reads.length, installationReads }).toEqual({ reads: 1, installationReads: 1 });

  // Two quiet minutes at full pace, then eight idle ones.
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect({ reads: reads.length, installationReads }).toEqual({ reads: 3, installationReads: 32 });

  window.dispatchEvent(new Event("pointerdown"));
  await vi.advanceTimersByTimeAsync(0);
  expect({ reads: reads.length, installationReads }).toEqual({ reads: 4, installationReads: 33 });

  stopInstallation();
  stopQuery();
  vi.useRealTimers();
});

test("startPolling schedules no further ticks when its callback stops itself", async () => {
  vi.useFakeTimers();
  setVisibility("hidden");
  setVisibility("visible");
  await vi.advanceTimersByTimeAsync(0);

  let tickCalls = 0;
  let stopFromTick: (() => void) | null = null;
  stopFromTick = startPolling(
    () => {
      tickCalls += 1;
      stopFromTick?.();
    },
    { activeMs: 1_000, idleMs: MINUTE },
  );

  await vi.advanceTimersByTimeAsync(1_000);
  expect(tickCalls).toBe(1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(tickCalls).toBe(1);

  let resumeCalls = 0;
  let stopFromResume: (() => void) | null = null;
  stopFromResume = startPolling(
    () => {
      resumeCalls += 1;
      stopFromResume?.();
    },
    { activeMs: 1_000, idleMs: MINUTE },
  );

  setVisibility("hidden");
  setVisibility("visible");
  expect(resumeCalls).toBe(1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(resumeCalls).toBe(1);
  vi.useRealTimers();
});

test("pollingInterval prunes detached queries before presence changes", () => {
  const interval = pollingInterval({ activeMs: 5_000, idleMs: MINUTE });
  let detachedObservers: Array<{
    options: { refetchInterval: unknown; enabled?: boolean };
    setOptions: () => void;
    refetch: () => Promise<void>;
  }> = [{ options: { refetchInterval: interval }, setOptions: () => {}, refetch: async () => {} }];
  let observerReadsAfterPrune = 0;
  let countReads = false;

  const detachedQuery = {
    get observers() {
      if (countReads) observerReadsAfterPrune += 1;
      return detachedObservers;
    },
    isActive: () => detachedObservers.length > 0,
  };
  const activeQuery = {
    observers: [
      { options: { refetchInterval: interval }, setOptions: () => {}, refetch: async () => {} },
    ],
    isActive: () => true,
  };

  interval(detachedQuery as never);
  detachedObservers = [];
  // A subsequent poll prunes the detached query without waiting for a presence transition.
  interval(activeQuery as never);

  countReads = true;
  setVisibility("hidden");
  setVisibility("visible");
  expect(observerReadsAfterPrune).toBe(0);
});
