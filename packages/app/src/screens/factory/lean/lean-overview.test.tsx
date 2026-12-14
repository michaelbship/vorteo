/** @vitest-environment jsdom */
import { useCallback, useLayoutEffect, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectFactoryState } from "@/components/sidebar/factory-state";
import { OwnerAccessExpired, type InstallationClient } from "@/execution-installation/client";
import { InstallationPanelModel } from "@/execution-installation/panel-model";
import { usePanelOwnerAccess } from "@/execution-installation/panel-owner-access";
import { LeanFactoryOverview } from "./lean-overview";
import { LeanPrivateFollowUps, PRIVATE_FOLLOW_UPS_METHOD } from "./private-follow-ups";

const fixture = vi.hoisted(() => ({
  retry: vi.fn(),
  releaseProps: vi.fn(),
  ownerProps: vi.fn(),
  view: null as unknown,
  owner: vi.fn(),
  access: "unlocked" as "none" | "checking" | "locked" | "unlocked",
  hostServerId: "owner-host" as string | null,
  lock: vi.fn(async () => undefined),
  useAccess: (() => ({})) as () => {
    status: string;
    lock(): Promise<void>;
    unlock(password: string): Promise<void>;
    expire?(): void;
  },
}));
vi.mock("./lean-factory-queries", () => ({
  useLeanFactoryReads: () => ({
    status: { error: new Error("Status unavailable"), refetch: fixture.retry },
    view: { data: fixture.view, error: null },
  }),
  useLeanActivity: () => ({}),
}));
vi.mock("../releases", () => ({
  LeanReleases: (props: unknown) => {
    fixture.releaseProps(props);
    return <button type="button">Release controls</button>;
  },
}));
vi.mock("../owner-answer-panel", () => ({
  FactoryOwnerAnswerPanel: (props: unknown) => {
    fixture.ownerProps(props);
    return <button type="button">Answer owner request</button>;
  },
}));
vi.mock("../overview-kit", () => ({
  Panel: ({ children }: { children: ReactNode }) => children,
  FactoryBoard: function MockFactoryBoard({
    lanes,
    context,
  }: {
    lanes: readonly {
      lane: string;
      issues: {
        number: number;
        title: string;
        agents: { agentId: string; serverId: string | null }[];
      }[];
    }[];
    context: {
      openAgent?: (agentId: string, serverId?: string) => void;
      machineBadges?: ReadonlyMap<number, string>;
      onMoveToTop?: (issue: number) => void;
    };
  }) {
    const handlePrioritize = useCallback(
      (event: React.MouseEvent<HTMLButtonElement>) => {
        const num = Number(event.currentTarget.dataset.issue);
        if (Number.isFinite(num)) context.onMoveToTop?.(num);
      },
      [context],
    );
    const handleOpen = useCallback(
      (event: React.MouseEvent<HTMLButtonElement>) => {
        const agentId = event.currentTarget.dataset.agentId;
        const serverId = event.currentTarget.dataset.serverId || undefined;
        if (agentId) context.openAgent?.(agentId, serverId);
      },
      [context],
    );
    const allIssues = lanes.flatMap((group) => group.issues);
    return (
      <div data-testid="mock-factory-board">
        {allIssues.map((issue) => (
          <div key={issue.number} data-testid={`board-issue-${issue.number}`}>
            <span>{issue.title}</span>
            {context.machineBadges?.get(issue.number) ? (
              <span data-testid={`machine-${issue.number}`}>
                {context.machineBadges.get(issue.number)}
              </span>
            ) : null}
            {issue.agents.map((agent) => (
              <button
                key={agent.agentId}
                type="button"
                data-agent-id={agent.agentId}
                data-server-id={agent.serverId ?? ""}
                onClick={handleOpen}
              >
                Open {agent.agentId}
              </button>
            ))}
            {context.onMoveToTop ? (
              <button type="button" data-issue={issue.number} onClick={handlePrioritize}>
                Prioritize #{issue.number}
              </button>
            ) : null}
          </div>
        ))}
      </div>
    );
  },
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SettingsRow: ({ label, trailing }: { label?: string; trailing?: ReactNode }) => (
    <div>
      <span>{label}</span>
      {trailing}
    </div>
  ),
  SettingsSection: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (store: { sessions: Record<string, unknown> }) => unknown) =>
    selector({ sessions: {} }),
}));
vi.mock("@/utils/navigate-to-agent", () => ({
  navigateToAgent: vi.fn(),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/components/settings/owner-lock", () => ({
  OwnerUnlockDialog: function UnlockDialog({ visible }: { visible: boolean }) {
    const access = fixture.useAccess();
    const submit = useCallback(() => void access.unlock("owner-password"), [access]);
    return visible ? (
      <button type="button" onClick={submit}>
        Submit owner password
      </button>
    ) : null;
  },
}));
vi.mock("@/execution-installation/owner-access", () => ({
  useOwnerAccess: () => fixture.useAccess(),
}));
vi.mock("@/execution-installation/policy", () => ({
  readExecutionInstallation: () => null,
  installationHostServerId: () => fixture.hostServerId,
}));
vi.mock("@/execution-installation/client", () => ({
  OwnerAccessExpired: class extends Error {},
  requestInstallationOwner: fixture.owner,
}));

function simpleAccess() {
  return { status: fixture.access, lock: fixture.lock, unlock: async () => {} };
}

beforeEach(() => {
  fixture.useAccess = simpleAccess;
});

afterEach(() => {
  cleanup();
  fixture.view = null;
  fixture.access = "unlocked";
  fixture.hostServerId = "owner-host";
  fixture.owner.mockReset();
  fixture.lock.mockClear();
});

const state = { mode: "lean", state: "on" } as ProjectFactoryState;

it("keeps the existing owner controls bound to the selected project when status fails", () => {
  const invoke = vi.fn();
  render(
    <LeanFactoryOverview
      serverId="owner-host"
      projectId="selected-project"
      name="Selected project"
      state={state}
      invoke={invoke}
      active
    />,
  );
  expect(screen.getByRole("button", { name: "Release controls" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Answer owner request" })).toBeTruthy();
  expect(fixture.releaseProps).toHaveBeenCalledWith({
    serverId: "owner-host",
    projectId: "selected-project",
    invoke,
  });
  expect(fixture.ownerProps).toHaveBeenCalledWith({
    entries: [
      expect.objectContaining({ serverId: "owner-host", projectId: "selected-project", state }),
    ],
  });
  expect(screen.getByRole("alert").textContent).toBe("Status unavailable");
  fireEvent.click(screen.getByRole("button", { name: "common.actions.retry" }));
  expect(fixture.retry).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalled();
});

const sha = "0123456789abcdef0123456789abcdef01234567";
const finding = (id: string, text: string) => ({ id, issue: 12, sha, text });
const page = (findings: unknown[], nextBefore: string | null = null) => ({
  output: { findings, nextBefore },
});
const ids = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
];

it("shows private follow-ups only for a project that advertises them", () => {
  fixture.owner.mockReturnValue(new Promise(() => {}));
  const overview = (serverId = "owner-host") => (
    <LeanFactoryOverview
      serverId={serverId}
      projectId="selected-project"
      name="Selected project"
      state={state}
      invoke={vi.fn()}
      active
    />
  );
  const base = {
    health: { alerts: [], deliveryLock: null },
    recipe: { valid: true, error: null },
    machines: [],
    deliveryQueue: [],
  };
  fixture.view = { ...base, readiness: { ownerActions: true, deliveryActions: true } };
  const view = render(overview());
  // An older daemon never sees the method.
  expect(fixture.owner).not.toHaveBeenCalled();
  fixture.view = {
    ...base,
    readiness: { ownerActions: true, deliveryActions: true, ownerPrivateFollowUps: true },
  };
  view.rerender(overview());
  expect(fixture.owner).toHaveBeenCalledWith("factory/lean", "", {
    method: PRIVATE_FOLLOW_UPS_METHOD,
    input: { projectId: "selected-project" },
  });
  cleanup();
  fixture.owner.mockClear();
  // Another server advertising the read for the same project id must not show the Host's findings.
  render(overview("remote-server"));
  expect(fixture.owner).not.toHaveBeenCalled();
  expect(screen.queryByText("projectFactory.lean.privateFollowUps.locked")).toBeNull();
});

/** Records the DOM at each commit, after mutation but before passive effects such as cleanup. */
function CommitProbe({ commits }: { commits: string[] }) {
  useLayoutEffect(() => {
    commits.push(document.body.textContent ?? "");
  });
  return null;
}

it("reads findings only through the owner bridge and hides them in the commit that locks", async () => {
  fixture.owner.mockResolvedValue(page([finding(ids[0]!, "Rotate the stale fixture key")]));
  const commits: string[] = [];
  const tree = () => (
    <>
      <LeanPrivateFollowUps serverId="owner-host" projectId="selected-project" available />
      <CommitProbe commits={commits} />
    </>
  );
  const view = render(tree());
  await screen.findByText("Rotate the stale fixture key");
  expect(fixture.owner).toHaveBeenCalledWith("factory/lean", "", {
    method: PRIVATE_FOLLOW_UPS_METHOD,
    input: { projectId: "selected-project" },
  });
  fixture.access = "locked";
  const before = commits.length;
  view.rerender(tree());
  // The first commit with the lock, before any effect cleanup, already has no private text.
  expect(commits[before]).toBeDefined();
  expect(commits[before]).not.toContain("Rotate the stale fixture key");
  expect(screen.getByText("projectFactory.lean.privateFollowUps.locked")).toBeTruthy();
});

it("never shows text from a bridge error, locked or unlocked", async () => {
  fixture.owner.mockRejectedValueOnce(new Error("SENTINEL private detail from the bridge"));
  const view = render(
    <LeanPrivateFollowUps serverId="owner-host" projectId="selected-project" available />,
  );
  await screen.findByText("projectFactory.lean.privateFollowUps.unavailable");
  expect(document.body.textContent).not.toContain("SENTINEL");
  fixture.access = "locked";
  view.rerender(
    <LeanPrivateFollowUps serverId="owner-host" projectId="selected-project" available />,
  );
  expect(document.body.textContent).not.toContain("SENTINEL");
});

it("drops a reply that arrives after the owner locked, even once unlocked again", async () => {
  let finish: (value: unknown) => void = () => {};
  fixture.owner.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const view = render(<LeanPrivateFollowUps serverId="owner-host" projectId="a" available />);
  fixture.access = "locked";
  view.rerender(<LeanPrivateFollowUps serverId="owner-host" projectId="a" available />);
  fixture.access = "unlocked";
  fixture.owner.mockReturnValueOnce(new Promise(() => {}));
  view.rerender(<LeanPrivateFollowUps serverId="owner-host" projectId="a" available />);
  await act(async () => finish(page([finding(ids[0]!, "Reply from before the lock")])));
  expect(screen.queryByText("Reply from before the lock")).toBeNull();
});

/** A real shared owner panel over a fake installation client, with one cancel held in flight. */
async function sharedOwnerPanel() {
  const job = {
    id: "00000000-0000-4000-8000-000000000001",
    revision: "00000000-0000-4000-8000-000000000002",
    target: "maintenance-controller",
    operation: "replacement",
    reason: "Update controller",
    createdAt: "2026-10-15T20:00:00.000Z",
    status: "approved",
    detail: "Waiting",
    cancelable: true,
  };
  let finishCancel: () => void = () => {};
  const client = {
    restartSummary: async () => null,
    restoreSession: async () => true,
    lock: async () => {},
    unlock: async () => {},
    passwordFile: null,
    sessionsSupported: true,
    profileSharingStatus: async () => null,
    resolveProfileConflict: async () => {},
    listRestarts: async () => [],
    listHelpers: async () => [],
    decide: async () => {},
    decideHelper: async () => {},
    enrollmentStatus: async () => null,
    maintenanceServices: async () => ({ installationId: "i", available: true, jobs: [job] }),
    cancelMaintenanceService: () =>
      new Promise((resolve) => {
        finishCancel = () => resolve({ ...job, status: "rejected", cancelable: false });
      }),
  } as unknown as ConstructorParameters<typeof InstallationPanelModel>[0];
  const model = new InstallationPanelModel(client as InstallationClient);
  await model.initialize();
  return { model, job, finishCancel: () => finishCancel() };
}

it("on an expired session clears findings at once and the owner can unlock and read again", async () => {
  const shared = await sharedOwnerPanel();
  fixture.useAccess = () => usePanelOwnerAccess({ model: shared.model, installationPresent: true });
  fixture.owner
    .mockResolvedValueOnce(page([finding(ids[0]!, "First private note")], ids[0]!))
    .mockRejectedValueOnce(new OwnerAccessExpired("expired"))
    .mockResolvedValueOnce(page([finding(ids[1]!, "Restored note")]));
  render(<LeanPrivateFollowUps serverId="owner-host" projectId="selected-project" available />);
  await screen.findByText("First private note");
  // Another owner action is in flight, so the shared panel is busy and still says unlocked.
  let cancel: Promise<void> = Promise.resolve();
  act(() => {
    cancel = shared.model.cancelMaintenanceService(shared.job as never);
  });
  expect(shared.model.getState().busy).toBe(true);
  fireEvent.click(screen.getByText("projectFactory.lean.privateFollowUps.older"));
  // The panel expires the shared session itself; nothing here sets the status.
  await screen.findByText("projectFactory.lean.privateFollowUps.unlock");
  expect(screen.queryByText("First private note")).toBeNull();
  expect(screen.getByText("projectFactory.lean.privateFollowUps.expired")).toBeTruthy();
  expect(shared.model.getState().unlocked).toBe(false);
  // The cancel that began under the old session finishes and cannot restore access.
  await act(async () => {
    shared.finishCancel();
    await cancel;
  });
  expect(shared.model.getState().unlocked).toBe(false);
  expect(screen.getByText("projectFactory.lean.privateFollowUps.unlock")).toBeTruthy();
  fireEvent.click(screen.getByText("projectFactory.lean.privateFollowUps.unlock"));
  fireEvent.click(screen.getByText("Submit owner password"));
  await screen.findByText("Restored note");
  expect(fixture.owner).toHaveBeenLastCalledWith("factory/lean", "", {
    method: PRIVATE_FOLLOW_UPS_METHOD,
    input: { projectId: "selected-project" },
  });
  expect(screen.queryByText("projectFactory.lean.privateFollowUps.expired")).toBeNull();
});

it("falls back to lock() for an owner source that cannot expire locally", async () => {
  const { model } = await sharedOwnerPanel();
  // An alternate source without expireSession: the hook then offers no expire().
  const source = {
    subscribe: model.subscribe,
    getState: model.getState,
    setPassword: (password: string) => model.setPassword(password),
    clearPasswordDraft: () => model.clearPasswordDraft(),
    unlock: () => model.unlock(),
    lock: () => model.lock(),
  };
  const lock = vi.spyOn(source, "lock");
  fixture.useAccess = () => usePanelOwnerAccess({ model: source, installationPresent: true });
  fixture.owner
    .mockResolvedValueOnce(page([finding(ids[0]!, "First private note")], ids[0]!))
    .mockRejectedValueOnce(new OwnerAccessExpired("expired"))
    .mockResolvedValueOnce(page([finding(ids[1]!, "Restored note")]));
  render(<LeanPrivateFollowUps serverId="owner-host" projectId="selected-project" available />);
  await screen.findByText("First private note");
  fireEvent.click(screen.getByText("projectFactory.lean.privateFollowUps.older"));
  await screen.findByText("projectFactory.lean.privateFollowUps.unlock");
  expect(lock).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("First private note")).toBeNull();
  fireEvent.click(screen.getByText("projectFactory.lean.privateFollowUps.unlock"));
  fireEvent.click(screen.getByText("Submit owner password"));
  await screen.findByText("Restored note");
});

it("pages older findings with the cursor the daemon returned", async () => {
  fixture.owner
    .mockResolvedValueOnce(page([finding(ids[0]!, "Newest note")], ids[0]!))
    .mockResolvedValueOnce(page([finding(ids[1]!, "Older note")]));
  render(<LeanPrivateFollowUps serverId="owner-host" projectId="selected-project" available />);
  await screen.findByText("Newest note");
  fireEvent.click(screen.getByText("projectFactory.lean.privateFollowUps.older"));
  await screen.findByText("Older note");
  expect(screen.getByText("Newest note")).toBeTruthy();
  expect(fixture.owner).toHaveBeenLastCalledWith("factory/lean", "", {
    method: PRIVATE_FOLLOW_UPS_METHOD,
    input: { projectId: "selected-project", before: ids[0] },
  });
  expect(screen.queryByText("projectFactory.lean.privateFollowUps.older")).toBeNull();
});

it("shows no private text for a reply that does not match the contract", async () => {
  fixture.owner.mockResolvedValue({
    output: { findings: [{ id: "x", issue: 1, sha, text: "Leak" }], nextBefore: null },
  });
  render(<LeanPrivateFollowUps serverId="owner-host" projectId="selected-project" available />);
  await screen.findByText("projectFactory.lean.privateFollowUps.unavailable");
  expect(screen.queryByText("Leak")).toBeNull();
});

it("renders the Live WIP Floor Board with machine badges and submits factory.lean.reprioritize", async () => {
  fixture.owner.mockResolvedValue({ output: { priorityOrder: [204] } });
  fixture.view = {
    readiness: { ownerActions: true, deliveryActions: true, ownerReprioritize: true },
    health: { alerts: [], deliveryLock: null },
    recipe: { valid: true, error: null },
    machines: [
      {
        installation: "srv_m5/selected-project",
        serverId: "srv_m5",
        friendlyName: "VortLab M5",
        freshness: "live",
        runnersOpen: 1,
        runnersMax: 2,
      },
    ],
    deliveryQueue: [],
    inFlight: [
      {
        issue: 204,
        title: "Underwater optics: Depth of Field",
        stage: "building",
        installation: "srv_m5/selected-project",
        waitingOn: null,
        pr: null,
        runner: {
          agentId: "builder-204",
          role: "lead",
          serverId: "srv_m5",
          installation: "srv_m5/selected-project",
          friendlyName: "VortLab M5",
        },
      },
    ],
  };

  render(
    <LeanFactoryOverview
      serverId="owner-host"
      projectId="selected-project"
      name="Mira"
      state={state}
      invoke={vi.fn()}
      active
    />,
  );

  expect(screen.getByTestId("mock-factory-board")).toBeTruthy();
  expect(screen.getByTestId("machine-204").textContent).toBe("VortLab M5");
  fireEvent.click(screen.getByRole("button", { name: "Prioritize #204" }));
  expect(fixture.owner).toHaveBeenCalledWith("factory/lean", "", {
    method: "factory.lean.reprioritize",
    input: { projectId: "selected-project", issue: 204, position: "top" },
  });
});
