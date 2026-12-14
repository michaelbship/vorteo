// @vitest-environment jsdom
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import React, { type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { useSessionStore } from "@/stores/session-store";
import { useProviderSubagentStore } from "@/subagents/provider-store";
import type { TodoEntry } from "@/types/stream";
import { useAgentPanelRequests } from "./agent-panel-requests";

vi.hoisted(async () => {
  globalThis.React = await import("react");
});

const SERVER_ID = "server-1";
const AGENT_ID = "parent";

function connectHost(listProviderSubagents: () => Promise<{ subagents: [] }>): void {
  useSessionStore
    .getState()
    .initializeSession(SERVER_ID, { listProviderSubagents } as unknown as DaemonClient);
  useSessionStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      [SERVER_ID]: {
        ...state.sessions[SERVER_ID],
        serverInfo: { features: { providerSubagents: true } } as never,
      },
    },
  }));
}

afterEach(() => {
  useSessionStore.getState().clearSession(SERVER_ID);
  useProviderSubagentStore.setState({
    descriptors: new Map(),
    timelines: new Map(),
    hiddenFromTrack: new Set(),
  });
});

describe("useAgentPanelRequests", () => {
  // The ready chat panel used to read sub-agent rows, the checklist, archive state and plugin
  // pills, and discard them; each checklist or child update re-rendered the whole chat. The panel
  // must keep the requests those reads started, including where no tracks are mounted.
  it("starts the panel's host requests and does not re-render on checklist or child updates", async () => {
    const listProviderSubagents = vi.fn(async () => ({ subagents: [] as [] }));
    connectHost(listProviderSubagents);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    }
    let renders = 0;
    const { unmount } = renderHook(
      () => {
        renders += 1;
        useAgentPanelRequests(SERVER_ID, AGENT_ID);
      },
      { wrapper },
    );
    await act(async () => {});

    expect(listProviderSubagents).toHaveBeenCalledTimes(1);
    expect(listProviderSubagents).toHaveBeenCalledWith(AGENT_ID);
    const cache = queryClient.getQueryCache();
    expect(cache.find({ queryKey: daemonConfigQueryKey(SERVER_ID) })?.getObserversCount()).toBe(1);
    expect(
      cache.find({ queryKey: providersSnapshotQueryKey(SERVER_ID, null) })?.getObserversCount(),
    ).toBe(1);
    const settled = renders;

    const checklist = [{ id: "t1", text: "Ship", status: "in_progress", completed: false }];
    act(() =>
      useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
        taskSnapshot: checklist as TodoEntry[],
      }),
    );
    expect(useSessionStore.getState().sessions[SERVER_ID]?.agentTasks.get(AGENT_ID)).toEqual(
      checklist,
    );
    act(() =>
      useProviderSubagentStore.getState().applyUpdate(SERVER_ID, {
        kind: "upsert",
        subagent: {
          id: "child",
          parentAgentId: AGENT_ID,
          provider: "claude",
          title: "general-purpose",
          description: "Read the logs",
          status: "running",
          createdAt: "2026-09-04T10:00:00.000Z",
          updatedAt: "2026-09-04T10:00:00.000Z",
          toolCallId: null,
        },
      }),
    );
    act(() =>
      useProviderSubagentStore.getState().applyUpdate(SERVER_ID, {
        kind: "timeline",
        parentAgentId: AGENT_ID,
        subagentId: "child",
        provider: "claude",
        item: { type: "assistant_message", text: "Reading" },
        timestamp: "2026-09-04T10:00:01.000Z",
        seq: 1,
        epoch: "epoch-1",
      }),
    );

    expect(renders).toBe(settled);
    expect(listProviderSubagents).toHaveBeenCalledTimes(1);

    unmount();
    expect(cache.find({ queryKey: daemonConfigQueryKey(SERVER_ID) })?.getObserversCount()).toBe(0);
    queryClient.clear();
  });
});
