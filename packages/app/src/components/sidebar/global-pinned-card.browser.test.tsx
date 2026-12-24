import React, { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { THREAD_FOLDER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { ToastProvider } from "@/contexts/toast-context";
import type { PinnedSidebarThread } from "@/hooks/use-sidebar-thread-pins";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { EMPTY_SIDEBAR_FOLDER_STATE, useSidebarFolderStore } from "@/sidebar-folders/store";
import { useSidebarFocusStore } from "@/sidebar-focus/store";
import { PinnedGroups } from "./pinned-rows";
import { SidebarNavRows } from "./sidebar-nav-rows";
import { SidebarGlobalCards } from "./global-cards";

vi.mock("expo-router", () => {
  const navigation = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() };
  return {
    router: navigation,
    useRouter: () => navigation,
    usePathname: () => "/",
    useLocalSearchParams: () => ({}),
    useGlobalSearchParams: () => ({}),
    useFocusEffect: () => {},
    useRootNavigationState: () => ({ key: "root" }),
    useNavigationContainerRef: () => ({ current: null }),
    Redirect: () => null,
    Stack: Object.assign(() => null, { Screen: () => null }),
    ExpoRoot: () => null,
  };
});

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => undefined,
  getHostRuntimeConnectionStatusSince: () => null,
  hasConfiguredLocalDaemonOverride: () => false,
  isHostRuntimeConnected: () => true,
  isHostRuntimeDirectoryLoading: () => false,
  useHostConfirmation: () => undefined,
  useHostMutations: () => undefined,
  useHostRegistryLoaded: () => true,
  useHostRegistryStatus: () => "ready",
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  useHostRuntimeClient: () => undefined,
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeConnectionStatuses: () => new Map(),
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeIsDirectoryLoading: () => false,
  useHostRuntimeLastError: () => null,
  useHostRuntimeSnapshot: () => null,
  useHosts: () => [{ serverId: "host-1", label: "Home", connections: [] }],
}));

let mount: HTMLDivElement | undefined;
let root: Root | undefined;
const initialSessions = useSessionStore.getState().sessions;
const NO_PINS: never[] = [];
const onPinnedDrawn = vi.fn();
const initialExpanded = { ...usePanelStore.getState().supportingCardExpanded };

afterEach(async () => {
  await act(async () => root?.unmount());
  mount?.remove();
  useSidebarFolderStore.setState(EMPTY_SIDEBAR_FOLDER_STATE);
  useSidebarFocusStore.setState({ focus: null });
  useSessionStore.setState({ sessions: initialSessions });
  usePanelStore.setState({ supportingCardExpanded: initialExpanded });
  vi.clearAllMocks();
});

async function renderSidebarTop() {
  await page.viewport(1280, 800);
  useSidebarFolderStore.setState({
    ...EMPTY_SIDEBAR_FOLDER_STATE,
    treeFolders: {
      "folder-1": {
        id: "folder-1",
        name: "Release work",
        parentId: null,
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    },
    treePinned: { "folder-1": true },
  });
  const askingAgent = {
    id: "agent-1",
    workspaceId: "ws-1",
    title: "Check deploy",
    status: "idle",
    questions: [
      {
        id: "q-1",
        question: "Proceed?",
        why: "Confirm before continuing.",
        recommendedDefault: "Yes",
        status: "open",
        audience: "owner",
        askedAt: "2026-12-22T00:00:00.000Z",
        input: { kind: "confirm" },
      },
    ],
  } as unknown as Agent;
  useSessionStore.setState({
    sessions: {
      ...initialSessions,
      "host-1": {
        agents: new Map([["agent-1", askingAgent]]),
        agentDetails: new Map(),
        workspaces: new Map(),
        serverInfo: { features: { agentQuestions: true } },
      } as (typeof initialSessions)[string],
    },
  });
  usePanelStore.setState({
    supportingCardExpanded: {
      ...initialExpanded,
      globalPinned: true,
      globalQuestions: true,
    },
  });

  mount = document.createElement("div");
  mount.style.width = "300px";
  document.body.appendChild(mount);
  const componentRoot = createRoot(mount);
  root = componentRoot;
  await act(async () =>
    componentRoot.render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <SidebarNavRows />
          <SidebarGlobalCards />
        </ToastProvider>
      </QueryClientProvider>,
    ),
  );
}

const treeFolder = (id: string, name: string) => ({
  id,
  name,
  parentId: null,
  createdAt: "2026-12-20T00:00:00.000Z",
});

/** What a message does to a thread's record: new objects, whether or not they say something new. */
function receiveThread(labels: Record<string, string>): void {
  const at = new Date("2026-12-22T00:00:00.000Z");
  const agent: Agent = {
    serverId: "host-1",
    id: "agent-1",
    workspaceId: "ws-1",
    parentAgentId: null,
    provider: "claude",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: at,
    updatedAt: at,
    lastUserMessageAt: null,
    lastActivityAt: at,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Plan the beds",
    cwd: "/work",
    model: null,
    labels,
  };
  useSessionStore.getState().setAgents("host-1", new Map([["agent-1", agent]]));
}

test("Pinned is not drawn again by a message, and follows its thread to another folder", async () => {
  await page.viewport(1280, 800);
  useSidebarFolderStore.setState({
    ...EMPTY_SIDEBAR_FOLDER_STATE,
    treeFolders: { garden: treeFolder("garden", "Garden"), roof: treeFolder("roof", "Roof") },
  });
  useSessionStore.getState().initializeSession("host-1", null);
  receiveThread({ [THREAD_FOLDER_ID_LABEL]: "garden" });
  const threads = [
    {
      key: "host-1:agent-1",
      serverId: "host-1",
      agentId: "agent-1",
      workspaceId: "ws-1",
      workspaceKey: "host-1:ws-1",
      projectViewKey: "project-1",
      projectName: "House",
      workspaceEntry: { title: "House", projectName: "House" },
      title: "Plan the beds",
      state: "done",
      openQuestions: 0,
      pinnedAt: "2026-12-22T00:00:00.000Z",
    } as unknown as PinnedSidebarThread,
  ];
  mount = document.createElement("div");
  document.body.appendChild(mount);
  const componentRoot = createRoot(mount);
  root = componentRoot;
  await act(async () =>
    componentRoot.render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <Profiler id="pinned" onRender={onPinnedDrawn}>
            <PinnedGroups folders={NO_PINS} workspaces={NO_PINS} threads={threads} />
          </Profiler>
        </ToastProvider>
      </QueryClientProvider>,
    ),
  );
  await expect.element(page.getByTestId("global-pinned-group-folder:garden")).toBeVisible();

  // Rows measure themselves once they are on the page; that is not the message's doing.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  onPinnedDrawn.mockClear();
  await act(async () => receiveThread({ [THREAD_FOLDER_ID_LABEL]: "garden" }));
  expect(onPinnedDrawn).not.toHaveBeenCalled();

  await act(async () => receiveThread({ [THREAD_FOLDER_ID_LABEL]: "roof" }));
  await expect.element(page.getByTestId("global-pinned-group-folder:roof")).toBeVisible();
});

test("renders Pinned as a collapsible top section matching History, Schedules, and Open questions font sizes", async () => {
  await renderSidebarTop();

  await expect.element(page.getByTestId("sidebar-sessions")).toBeVisible();
  await expect.element(page.getByTestId("sidebar-schedules")).toBeVisible();
  await expect.element(page.getByTestId("global-pinned-card")).toBeVisible();
  await expect.element(page.getByTestId("global-pinned-folder-folder-1")).toBeVisible();
  await expect.element(page.getByTestId("global-open-questions-card")).toBeVisible();

  const historyText = page.getByTestId("sidebar-sessions").element().querySelector("[dir='auto']");
  const schedulesText = page
    .getByTestId("sidebar-schedules")
    .element()
    .querySelector("[dir='auto']");
  const pinnedTitle = page.getByTestId("global-pinned-card-toggle-title").element();
  const questionsTitle = page.getByTestId("global-open-questions-card-toggle-title").element();

  expect(historyText).not.toBeNull();
  expect(schedulesText).not.toBeNull();
  const historyFontSize = getComputedStyle(historyText!).fontSize;
  expect(getComputedStyle(schedulesText!).fontSize).toBe(historyFontSize);
  expect(getComputedStyle(pinnedTitle).fontSize).toBe(historyFontSize);
  expect(getComputedStyle(questionsTitle).fontSize).toBe(historyFontSize);
  expect(
    Math.abs(pinnedTitle.getBoundingClientRect().left - historyText!.getBoundingClientRect().left),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      questionsTitle.getBoundingClientRect().left - historyText!.getBoundingClientRect().left,
    ),
  ).toBeLessThanOrEqual(1);

  // Collapsing Pinned hides its body; clicking again re-expands it.
  const toggle = page.getByTestId("global-pinned-card-toggle");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect
    .poll(
      () => page.getByTestId("global-pinned-card-body").element().getBoundingClientRect().height,
    )
    .toBeLessThanOrEqual(1);
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await expect
    .poll(
      () => page.getByTestId("global-pinned-card-body").element().getBoundingClientRect().height,
    )
    .toBeGreaterThan(20);
});

test("right click on a pinned folder offers Unpin, which takes it out of Pinned", async () => {
  await renderSidebarTop();

  const row = page.getByTestId("global-pinned-folder-folder-1");
  await expect.element(row).toBeVisible();
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 40,
    clientY: 40,
  });
  await act(async () => {
    row.element().dispatchEvent(event);
  });
  // Our menu replaces the browser's own.
  expect(event.defaultPrevented).toBe(true);

  await page.getByTestId("global-pinned-folder-context-folder-1-unpin").click();
  await expect.poll(() => useSidebarFolderStore.getState().treePinned?.["folder-1"]).not.toBe(true);
});
