/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { afterEach, expect, it, vi } from "vitest";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { queryClient } from "@/data/query-client";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { mountMessageQueueClient } from "@/message-queue/runtime";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { SidebarDisclosureBody } from "./disclosure-body";
import { SidebarWorkspaceTrailingDetails } from "./sidebar-workspace-row-content";

vi.mock("@/message-queue/outbox-notifications", () => ({
  notifyOutboxChange: () => {},
  watchOutboxChanges: () => () => {},
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeIsConnected: () => true }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { sidebarRowItems: { activityBadges: true, labels: false } },
  }),
}));
vi.mock("./sidebar-width", () => ({ useSidebarWidth: () => 320 }));
// These pull in plugin modules that jsdom cannot load; the row's other marks are not under test.
vi.mock("./factory-instructions", () => ({ useProjectFactory: () => ({ data: undefined }) }));
vi.mock("./factory-status", () => ({ WorkspaceStatusLine: () => null }));
vi.mock("@/components/workspace-hover-card", () => ({ WorkspaceHoverCard: () => null }));
vi.mock("@/workspace-labels", () => ({ useWorkspaceLabelDefinitions: () => [] }));
vi.mock("@/workspace/lifecycle/indicators", () => ({ WorkspaceLifecycleIndicators: () => null }));
vi.mock("@/execution-installation/environment-icon", () => ({
  ExecutionEnvironmentIcon: () => null,
  useHasExecutionEnvironment: () => false,
}));
vi.mock("@/task-checklist/workspace-progress", () => ({ WorkspaceChecklistProgress: () => null }));
vi.mock("@/open-questions/workspace-count", () => ({ WorkspaceOpenQuestionCount: () => null }));

const SERVER_ID = "server-1";
const AGENTS_PER_ROW = 3;

function fakeDaemon() {
  const requests: string[] = [];
  const snapshot = (agentId: string) => ({ agentId, revision: 1, paused: false, items: [] });
  const client = {
    isConnected: true,
    getLastServerInfoMessage: () => ({ features: { durableMessageQueue: true } }),
    subscribeMessageQueue: async (input: { agentId: string; subscribed: boolean }) => {
      requests.push(`${input.subscribed ? "subscribe" : "unsubscribe"} ${input.agentId}`);
      return { snapshot: snapshot(input.agentId), error: null };
    },
    readMessageQueue: async (agentId: string) => {
      requests.push(`read ${agentId}`);
      return { snapshot: snapshot(agentId), error: null };
    },
    listProviderSubagents: async (parentAgentId: string) => {
      requests.push(`list ${parentAgentId}`);
      return { subagents: [] };
    },
    on: () => () => {},
    subscribeConnectionStatus: () => () => {},
  };
  return { requests, client: client as unknown as DaemonClient };
}

function seedRows(client: DaemonClient, workspaceIds: string[]) {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, client, 1);
  store.updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: null,
    version: "test",
    features: { durableMessageQueue: true, providerSubagents: true },
  });
  const agents = new Map<string, Agent>();
  for (const workspaceId of workspaceIds)
    for (let index = 0; index < AGENTS_PER_ROW; index += 1) {
      const id = `${workspaceId}-agent-${index}`;
      agents.set(id, {
        id,
        serverId: SERVER_ID,
        workspaceId,
        status: "idle",
        turn: { phase: "idle", cancellationRequestId: null },
        createdAt: new Date(0),
        updatedAt: new Date(0),
        lastActivityAt: new Date(0),
        pendingPermissions: [],
        requiresAttention: false,
        archivedAt: null,
        parentAgentId: null,
        labels: {},
      } as unknown as Agent);
    }
  store.setAgents(SERVER_ID, agents);
}

const rows = new Map(
  ["collapsed-project", "inactive-panel"].map((workspaceId) => [
    workspaceId,
    {
      serverId: SERVER_ID,
      workspaceId,
      workspaceKey: `${SERVER_ID}:${workspaceId}`,
      scripts: [],
      labels: [],
    } as unknown as SidebarWorkspaceEntry,
  ]),
);

function Row({ workspaceId }: { workspaceId: string }) {
  const workspace = rows.get(workspaceId);
  return workspace ? <SidebarWorkspaceTrailingDetails workspace={workspace} /> : null;
}

/** A collapsed project section and an inactive retained panel both keep their rows mounted. */
function Sidebar({ expanded, panelActive }: { expanded: boolean; panelActive: boolean }) {
  return (
    <QueryClientProvider client={queryClient}>
      <SidebarDisclosureBody expanded={expanded}>
        <Row workspaceId="collapsed-project" />
      </SidebarDisclosureBody>
      <RetainedPanelActivity active={panelActive}>
        <Row workspaceId="inactive-panel" />
      </RetainedPanelActivity>
    </QueryClientProvider>
  );
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  useSessionStore.getState().clearSession(SERVER_ID);
  queryClient.clear();
});

it("asks for a row's queues and sub-agents only once the row is shown", async () => {
  const daemon = fakeDaemon();
  const unmount = mountMessageQueueClient(SERVER_ID, daemon.client);
  seedRows(daemon.client, ["collapsed-project", "inactive-panel"]);

  const view = render(<Sidebar expanded={false} panelActive={false} />);
  await act(async () => {});
  expect(daemon.requests).toEqual([]);

  view.rerender(<Sidebar expanded panelActive={false} />);
  await act(async () => {});
  const shown = Array.from(
    { length: AGENTS_PER_ROW },
    (_, index) => `collapsed-project-agent-${index}`,
  );
  expect([...daemon.requests].sort()).toEqual(
    [...shown.map((id) => `list ${id}`), ...shown.map((id) => `subscribe ${id}`)].sort(),
  );

  // Hiding the row again keeps what it holds rather than unsubscribing and asking again later.
  daemon.requests.length = 0;
  vi.useFakeTimers();
  view.rerender(<Sidebar expanded={false} panelActive={false} />);
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  view.rerender(<Sidebar expanded panelActive={false} />);
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(daemon.requests).toEqual([]);
  unmount();
});
