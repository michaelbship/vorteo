// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SidebarSyncNotice } from "./status";
import { useSidebarSyncStatus } from "./use-sidebar-sync";

vi.hoisted(async () => {
  globalThis.React = await import("react");
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

vi.mock("lucide-react-native", () => ({
  CloudOff: () => <span data-testid="sidebar-sync-offline-icon" />,
}));

const hostMock = vi.hoisted(() => ({
  connectionStatus: "offline" as "online" | "offline",
  reconnectHost: vi.fn<(serverId: string) => Promise<boolean>>(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getSnapshot: () => ({
      client: hostMock.connectionStatus === "online" ? {} : null,
      connectionStatus: hostMock.connectionStatus,
    }),
    reconnectHost: hostMock.reconnectHost,
  }),
  useHosts: () => [],
  useHostRegistryLoaded: () => true,
}));

vi.mock("@/components/sidebar/sidebar-separator", () => ({
  SidebarSeparator: () => null,
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="sidebar-sync-spinner" />,
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => children,
  TooltipContent: () => null,
}));

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  hostMock.connectionStatus = "offline";
  hostMock.reconnectHost.mockReset();
  useSidebarSyncStatus.setState({
    status: "pending",
    error: "Sidebar host is disconnected",
    retrying: false,
    serverId: "srv_host",
    foldersSupported: false,
    placementSupport: "unknown",
    hostSnapshotApplied: false,
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  queryClient.clear();
});

function renderNotice(compact = false) {
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <SidebarSyncNotice compact={compact} />
      </QueryClientProvider>,
    );
  });
}

it("shows a spinner immediately while reconnecting an offline host, coalesces double-taps, and settles on failure", async () => {
  let resolveReconnect!: (online: boolean) => void;
  hostMock.reconnectHost.mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        resolveReconnect = resolve;
      }),
  );

  renderNotice();

  const initialButton = container.querySelector(
    '[data-testid="sidebar-sync-error"]',
  ) as HTMLElement | null;
  expect(initialButton).not.toBeNull();
  expect(container.textContent).toContain("Host unavailable");

  act(() => {
    initialButton?.click();
  });

  expect(container.querySelector('[data-testid="sidebar-sync-spinner"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="sidebar-sync-pending"]')).not.toBeNull();
  expect(container.textContent).toContain("Reconnecting to host…");

  // Second tap while in flight must coalesce rather than starting a duplicate reconnect.
  act(() => {
    (
      container.querySelector('[data-testid="sidebar-sync-pending"]') as HTMLElement | null
    )?.click();
  });

  await act(async () => {
    await Promise.resolve();
  });
  expect(hostMock.reconnectHost).toHaveBeenCalledTimes(1);
  expect(hostMock.reconnectHost).toHaveBeenCalledWith("srv_host");

  await act(async () => {
    resolveReconnect(false);
    await Promise.resolve();
  });

  expect(container.querySelector('[data-testid="sidebar-sync-spinner"]')).toBeNull();
  expect(container.querySelector('[data-testid="sidebar-sync-error"]')).not.toBeNull();
  expect(container.textContent).toContain("Host unavailable");
});

it("clears the notice once host reconnect and sidebar sync succeed", async () => {
  hostMock.reconnectHost.mockImplementation(async () => {
    hostMock.connectionStatus = "online";
    useSidebarSyncStatus.setState({ status: "synced", error: undefined });
    return true;
  });

  renderNotice();

  const button = container.querySelector(
    '[data-testid="sidebar-sync-error"]',
  ) as HTMLElement | null;
  expect(button).not.toBeNull();

  await act(async () => {
    button?.click();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(hostMock.reconnectHost).toHaveBeenCalledWith("srv_host");
  expect(container.querySelector('[data-testid="sidebar-sync-error"]')).toBeNull();
  expect(container.querySelector('[data-testid="sidebar-sync-pending"]')).toBeNull();
});

it("recovers after a rejected reconnect attempt and supports compact rail mode and sync error copy", async () => {
  hostMock.reconnectHost
    .mockRejectedValueOnce(new Error("Network unreachable"))
    .mockImplementationOnce(async () => {
      hostMock.connectionStatus = "online";
      useSidebarSyncStatus.setState({ status: "synced", error: undefined });
      return true;
    });

  renderNotice(true);

  const compactButton = container.querySelector(
    '[data-testid="sidebar-sync-error"]',
  ) as HTMLElement | null;
  expect(compactButton).not.toBeNull();
  // Compact mode renders only the icon, not the text copy.
  expect(container.textContent).toBe("");

  await act(async () => {
    compactButton?.click();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(useSidebarSyncStatus.getState().retrying).toBe(false);
  expect(useSidebarSyncStatus.getState().error).toBe("Network unreachable");

  // Re-render expanded to verify non-disconnected error copy and retry recovery.
  renderNotice(false);
  expect(container.textContent).toContain("Network unreachable. Tap to retry.");

  await act(async () => {
    (container.querySelector('[data-testid="sidebar-sync-error"]') as HTMLElement | null)?.click();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(hostMock.reconnectHost).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[data-testid="sidebar-sync-error"]')).toBeNull();
});
