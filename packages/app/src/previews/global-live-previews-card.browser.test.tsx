import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { GlobalLivePreviewsCard } from "./global-live-previews-card";
import { useLivePreviewCleanupStore } from "./live-preview-cleanup-store";
import { LIVE_PREVIEW_STALE_MS } from "./live-preview-model";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(async () => true),
  toastShow: vi.fn(),
  restartPreview: vi.fn(async () => ({ accepted: true })),
  killTerminal: vi.fn(async () => undefined),
  previewsAction: vi.fn(async () => ({ gallery: { revision: 2, versions: [], variantSets: [] } })),
  metaVersions: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ show: mocks.toastShow }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirm }));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: vi.fn() }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({ navigateToWorkspace: vi.fn() }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "srv_1", label: "VortLab" }],
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeSnapshot: () => null,
}));
vi.mock("./use-previews", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./use-previews")>();
  return {
    ...actual,
    useGlobalLivePreviews: () => ({
      data: { revision: 1, versions: mocks.metaVersions, variantSets: [] },
    }),
    usePreviewsHttpBase: () => null,
  };
});

const SAFE_METRICS = {
  frame: { x: 0, y: 0, width: 1280, height: 800 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};
const SIDEBAR_STYLE = { width: 320, paddingHorizontal: 12 };

const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];

beforeEach(() => {
  vi.stubGlobal("React", React);
  mocks.confirm.mockReset();
  mocks.confirm.mockResolvedValue(true);
  mocks.toastShow.mockReset();
  mocks.restartPreview.mockReset();
  mocks.restartPreview.mockResolvedValue({ accepted: true });
  mocks.killTerminal.mockReset();
  mocks.previewsAction.mockReset();
  mocks.previewsAction.mockResolvedValue({
    gallery: { revision: 2, versions: [], variantSets: [] },
  });
  useLivePreviewCleanupStore.setState({ lastUsedAt: {}, dismissedStopped: {}, sort: "newest" });
  usePanelStore.setState((state) => ({
    supportingCardExpanded: { ...state.supportingCardExpanded, globalPreviews: true },
  }));
});

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  useSessionStore.setState({ sessions: {} });
});

function seedSession() {
  const now = Date.now();
  const staleAt = new Date(now - LIVE_PREVIEW_STALE_MS - 3_600_000);
  const recentAt = new Date(now - 30 * 60_000);

  const runningRecent = {
    id: "wks_recent",
    name: "recent-app",
    title: "recent-app",
    projectDisplayName: "Vorteo",
    lastUserMessageAt: recentAt,
    createdAt: new Date(now - 2 * 3_600_000),
    scripts: [
      {
        scriptName: "web-recent",
        type: "service",
        lifecycle: "running",
        terminalId: "term_recent",
        preview: { state: "ready", origin: "https://lab.example.ts.net:32791" },
      },
    ],
  } as unknown as WorkspaceDescriptor;

  const runningStale = {
    id: "wks_stale",
    name: "stale-app",
    title: "stale-app",
    projectDisplayName: "Vorteo",
    lastUserMessageAt: staleAt,
    createdAt: new Date(now - 72 * 3_600_000),
    scripts: [
      {
        scriptName: "web-stale",
        type: "service",
        lifecycle: "running",
        terminalId: "term_stale",
        preview: { state: "ready", origin: "https://lab.example.ts.net:32792" },
      },
    ],
  } as unknown as WorkspaceDescriptor;

  const stoppedPlain = {
    id: "wks_stopped_plain",
    name: "stopped-plain",
    title: "stopped-plain",
    projectDisplayName: "Vorteo",
    lastUserMessageAt: staleAt,
    createdAt: new Date(now - 48 * 3_600_000),
    scripts: [
      {
        scriptName: "deck-review",
        type: "service",
        lifecycle: "stopped",
        preview: {
          state: "stopped",
          stopReason: "stopped",
          stoppedAt: "2026-12-07T10:00:00.000Z",
          origin: "https://lab.example.ts.net:32793",
        },
      },
    ],
  } as unknown as WorkspaceDescriptor;

  const stoppedArtifact = {
    id: "wks_stopped_art",
    name: "stopped-art",
    title: "stopped-art",
    projectDisplayName: "Syn3h",
    lastUserMessageAt: staleAt,
    createdAt: new Date(now - 30 * 3_600_000),
    scripts: [
      {
        scriptName: "web-art",
        type: "service",
        lifecycle: "stopped",
        preview: {
          state: "stopped",
          stopReason: "stopped",
          stoppedAt: "2026-12-07T11:00:00.000Z",
          origin: "https://lab.example.ts.net:32794",
        },
      },
    ],
  } as unknown as WorkspaceDescriptor;

  mocks.metaVersions = [
    {
      id: "ver_stopped_art_1234",
      lineage: "vehicle-lab-v2",
      number: 1,
      kind: "url",
      title: "Jet Hex-Tail Fold",
      liveUrl: "https://lab.example.ts.net:32794/",
      workspaceId: "wks_stopped_art",
      agentId: "agent_art",
      createdAt: new Date(now - 30 * 3_600_000).toISOString(),
      hasThumbnail: false,
      annotations: [],
    },
  ];

  useSessionStore.setState({
    sessions: {
      srv_1: {
        client: {
          restartWorkspaceScriptPreview: mocks.restartPreview,
          killTerminal: mocks.killTerminal,
          previewsAction: mocks.previewsAction,
        },
        serverInfo: {
          features: {
            artifactsV2: true,
            previewRestart: true,
            previewStop: true,
            previewStopOutcome: true,
          },
        },
        workspaces: new Map([
          [runningRecent.id, runningRecent],
          [runningStale.id, runningStale],
          [stoppedPlain.id, stoppedPlain],
          [stoppedArtifact.id, stoppedArtifact],
        ]),
        agents: new Map(),
      } as unknown as ReturnType<typeof useSessionStore.getState>["sessions"][string],
    },
  });
}

function mountCard(): HTMLDivElement {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <SafeAreaProvider initialMetrics={SAFE_METRICS}>
          <View style={SIDEBAR_STYLE}>
            <GlobalLivePreviewsCard />
          </View>
        </SafeAreaProvider>
      </QueryClientProvider>,
    );
  });
  return container;
}

describe("GlobalLivePreviewsCard batch cleanup menu", () => {
  it("deletes all stopped previews and stops running previews unused for 1+ day", async () => {
    await page.viewport(1280, 800);
    seedSession();
    mountCard();

    await expect
      .element(page.getByTestId("global-live-previews-card-count"))
      .toHaveTextContent("4");

    // Count badge sits on the right, immediately to the left of the filter and cleanup controls while expanded.
    const countEl = page.getByTestId("global-live-previews-card-count").element();
    const arrowEl = page.getByTestId("global-live-previews-card-toggle-arrow").element();
    const filterEl = page.getByTestId("global-live-previews-filter-trigger").element();
    const cleanupEl = page.getByTestId("global-live-previews-cleanup-trigger").element();
    expect(arrowEl.compareDocumentPosition(countEl) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(countEl.compareDocumentPosition(filterEl) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );
    expect(filterEl.compareDocumentPosition(cleanupEl) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );

    // Collapsing hides the filter and cleanup controls while keeping the count on the right.
    const toggle = page.getByTestId("global-live-previews-card-toggle");
    await toggle.click();
    await expect.element(page.getByTestId("global-live-previews-card-count")).toBeVisible();
    expect(
      document.querySelector('[data-testid="global-live-previews-filter-trigger"]'),
    ).toBeNull();
    expect(
      document.querySelector('[data-testid="global-live-previews-cleanup-trigger"]'),
    ).toBeNull();
    await toggle.click();
    await expect.element(page.getByTestId("global-live-previews-filter-trigger")).toBeVisible();

    const trigger = page.getByTestId("global-live-previews-cleanup-trigger");
    await expect.element(trigger).toBeVisible();
    await trigger.click();

    const deleteStoppedItem = page.getByTestId("global-live-previews-cleanup-delete-stopped");
    const stopStaleItem = page.getByTestId("global-live-previews-cleanup-stop-stale");
    await expect.element(deleteStoppedItem).toHaveTextContent("Delete stopped previews (2)");
    await expect.element(stopStaleItem).toHaveTextContent("Stop previews unused for 1+ day (1)");

    await deleteStoppedItem.click();

    await expect.poll(() => mocks.confirm.mock.calls.length).toBe(1);
    await expect.poll(() => mocks.previewsAction.mock.calls.length).toBe(1);
    expect(mocks.previewsAction).toHaveBeenCalledWith(
      { kind: "removeLineage", lineage: "vehicle-lab-v2" },
      "agent_art",
    );
    await expect
      .element(page.getByTestId("global-live-previews-card-count"))
      .toHaveTextContent("2");
    expect(mocks.toastShow).toHaveBeenCalledWith("Deleted 2 stopped previews");

    // Reopen the menu: stopped previews are gone; only the stale running preview remains eligible.
    await trigger.click();
    await expect
      .element(page.getByTestId("global-live-previews-cleanup-delete-stopped"))
      .toHaveAttribute("aria-disabled", "true");
    await page.getByTestId("global-live-previews-cleanup-stop-stale").click();

    await expect.poll(() => mocks.confirm.mock.calls.length).toBe(2);
    await expect.poll(() => mocks.restartPreview.mock.calls.length).toBe(1);
    expect(mocks.restartPreview).toHaveBeenCalledWith("wks_stale", "web-stale", "stop");
    expect(mocks.toastShow).toHaveBeenCalledWith("Stopping 1 unused preview");
  });

  it("defaults to newest created and switches sort and status filters from the header menu", async () => {
    await page.viewport(1280, 800);
    seedSession();
    const container = mountCard();

    const rowNodes = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>('[data-testid^="global-live-preview-srv_1:"]'),
      );

    // Default sort is newest created at top: web-recent (-2h), Jet Hex-Tail Fold (-30h), deck-review (-48h), web-stale (-72h).
    expect(rowNodes().map((el) => el.getAttribute("data-testid"))).toEqual([
      "global-live-preview-srv_1:wks_recent:web-recent",
      "global-live-preview-srv_1:wks_stopped_art:web-art",
      "global-live-preview-srv_1:wks_stopped_plain:deck-review",
      "global-live-preview-srv_1:wks_stale:web-stale",
    ]);

    // Switch to alphabetical sort through the upper-right filter & sort menu.
    const filterTrigger = page.getByTestId("global-live-previews-filter-trigger");
    await filterTrigger.click();
    await page.getByTestId("global-live-previews-sort-alphabetical").click();
    expect(rowNodes().map((el) => el.getAttribute("data-testid"))).toEqual([
      "global-live-preview-srv_1:wks_stopped_plain:deck-review",
      "global-live-preview-srv_1:wks_stopped_art:web-art",
      "global-live-preview-srv_1:wks_recent:web-recent",
      "global-live-preview-srv_1:wks_stale:web-stale",
    ]);

    // Filter to running only.
    await filterTrigger.click();
    await page.getByTestId("global-live-previews-filter-running").click();
    expect(rowNodes().map((el) => el.getAttribute("data-testid"))).toEqual([
      "global-live-preview-srv_1:wks_recent:web-recent",
      "global-live-preview-srv_1:wks_stale:web-stale",
    ]);
    await expect
      .element(page.getByTestId("global-live-previews-card-count"))
      .toHaveTextContent("2");
  });

  it("opens the cleanup and filter menus at compact phone width", async () => {
    await page.viewport(390, 844);
    seedSession();
    mountCard();

    const cleanupTrigger = page.getByTestId("global-live-previews-cleanup-trigger");
    await expect.element(cleanupTrigger).toBeVisible();
    await cleanupTrigger.click();
    await expect
      .element(page.getByTestId("global-live-previews-cleanup-delete-stopped"))
      .toBeVisible();
    await expect.element(page.getByTestId("global-live-previews-cleanup-stop-stale")).toBeVisible();

    const filterTrigger = page.getByTestId("global-live-previews-filter-trigger");
    await expect.element(filterTrigger).toBeVisible();
    await filterTrigger.click();
    await expect.element(page.getByTestId("global-live-previews-sort-newest")).toBeVisible();
    await expect.element(page.getByTestId("global-live-previews-filter-running")).toBeVisible();
  });

  it("retires stopped previews in the broker and uses global delete when capabilities are advertised", async () => {
    await page.viewport(1280, 800);
    seedSession();
    const session = useSessionStore.getState().sessions.srv_1!;
    useSessionStore.setState({
      sessions: {
        srv_1: {
          ...session,
          serverInfo: {
            ...session.serverInfo,
            features: {
              ...session.serverInfo?.features,
              previewRetire: true,
              previewsGlobalDelete: true,
            },
          },
        } as typeof session,
      },
    });
    mountCard();

    await page.getByTestId("global-live-previews-cleanup-trigger").click();
    await page.getByTestId("global-live-previews-cleanup-delete-stopped").click();

    await expect.poll(() => mocks.restartPreview.mock.calls.length).toBe(2);
    expect(mocks.restartPreview).toHaveBeenCalledWith("wks_stopped_plain", "deck-review", "retire");
    expect(mocks.restartPreview).toHaveBeenCalledWith("wks_stopped_art", "web-art", "retire");
    await expect.poll(() => mocks.previewsAction.mock.calls.length).toBe(1);
    expect(mocks.previewsAction).toHaveBeenCalledWith(
      { kind: "removeLineage", lineage: "vehicle-lab-v2", versionId: "ver_stopped_art_1234" },
      "agent_art",
      { scope: "global" },
    );
  });
});
