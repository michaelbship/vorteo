import React, { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { useSidebarThreadFoldStore } from "@/stores/sidebar-thread-fold-store";
import {
  WorkspaceThreadFoldToggle,
  WorkspaceThreadLines,
} from "@/components/sidebar/workspace-thread-rows";

const navigation = vi.hoisted(() => ({ opened: [] as string[] }));

vi.mock("@/hooks/use-archive-agent", () => ({
  usePendingArchiveAgentIds: () => new Set<string>(),
}));
vi.mock("@/utils/navigate-to-agent", () => ({
  navigateToAgent: ({ agentId }: { agentId: string }) => {
    navigation.opened.push(agentId);
    return agentId;
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params?.count === undefined ? key : `${key}:${String(params.count)}`,
  }),
}));

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

const mounted: { root: Root; container: HTMLDivElement }[] = [];

function mount(node: ReactElement): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted.push({ root, container });
  return container;
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  navigation.opened.length = 0;
  useSidebarThreadFoldStore.setState({ openWorkspaceKeys: new Set() });
});

const OPEN_TURN = { phase: "open", turnId: "t", startedAt: null, cancellationRequestId: null };
const IDLE_TURN = { phase: "idle", cancellationRequestId: null };

function thread(id: string, workspaceId: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id,
    workspaceId,
    title: id,
    status: "idle",
    turn: IDLE_TURN,
    pendingPermissions: [],
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    archivedAt: null,
    parentAgentId: null,
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    labels: {},
    ...overrides,
  } as unknown as Agent;
}

function seed(agents: Agent[]): void {
  useSessionStore.setState(
    (state) =>
      ({
        sessions: {
          ...state.sessions,
          srv: { agents: new Map(agents.map((agent) => [agent.id, agent])) },
        },
      }) as never,
  );
}

function workspace(workspaceId: string): SidebarWorkspaceEntry {
  return {
    serverId: "srv",
    workspaceId,
    workspaceKey: `srv:${workspaceId}`,
  } as unknown as SidebarWorkspaceEntry;
}

function Row({ entry }: { entry: SidebarWorkspaceEntry }) {
  return (
    <>
      <WorkspaceThreadFoldToggle workspace={entry} />
      <WorkspaceThreadLines workspace={entry} />
    </>
  );
}

describe("folding a workspace's threads out in the sidebar", () => {
  it("shows the thread count, folds the threads out in order of need, and opens one", () => {
    seed([
      thread("working", "w", { status: "running", turn: OPEN_TURN as Agent["turn"] }),
      thread("asking", "w", {
        pendingPermissions: [
          { id: "p", provider: "codex", name: "shell", kind: "tool", input: {} },
        ],
      } as Partial<Agent>),
      thread("quiet", "w"),
    ]);
    const container = mount(<Row entry={workspace("w")} />);
    const toggle = container.querySelector(
      '[data-testid="sidebar-workspace-threads-toggle-srv:w"]',
    ) as HTMLElement | null;
    expect(toggle?.textContent).toContain("3");
    expect(toggle?.getAttribute("aria-label")).toBe("sidebar.threads.show:3");

    act(() => toggle?.click());
    const lines = [
      ...container.querySelectorAll('[data-testid^="sidebar-workspace-thread-"]'),
    ].filter((element) =>
      /^sidebar-workspace-thread-[a-z]+$/.test(element.getAttribute("data-testid") ?? ""),
    );
    expect(lines.map((line) => line.getAttribute("data-testid"))).toEqual([
      "sidebar-workspace-thread-asking",
      "sidebar-workspace-thread-working",
      "sidebar-workspace-thread-quiet",
    ]);
    expect(
      lines.map((line) =>
        line
          .querySelector('[data-testid^="sidebar-workspace-thread-mark-"]')
          ?.getAttribute("data-testid"),
      ),
    ).toEqual([
      "sidebar-workspace-thread-mark-needs_input",
      "sidebar-workspace-thread-mark-running",
      "sidebar-workspace-thread-mark-done",
    ]);
    expect(toggle?.getAttribute("aria-label")).toBe("sidebar.threads.hide");

    act(() => (lines[0] as HTMLElement).click());
    expect(navigation.opened).toEqual(["asking"]);
  });

  it("offers nothing to fold for a workspace with one thread", () => {
    seed([thread("only", "solo")]);
    const container = mount(<Row entry={workspace("solo")} />);
    expect(container.querySelector('[data-testid^="sidebar-workspace-threads-"]')).toBeNull();
  });
});
