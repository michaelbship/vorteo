/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FactoryProjectActions } from "./factory-project-actions";
import { openFactoryDialog, ProjectFactoryDialog } from "./project-factory";
const fixture = vi.hoisted(() => {
  const invoke = vi.fn();
  return {
    invoke,
    plugin: { id: "factory", serverId: "host", invoke },
    checkout: vi.fn(),
    error: vi.fn(),
    confirm: vi.fn(),
    lean: false,
    setup: false,
    openExternal: vi.fn(),
    ownerInvoke: vi.fn(),
    ownerStatus: "unlocked",
    desktopManaged: false,
    installation: null as { environments: { kind: string; serverId: string }[] } | null,
    clients: [] as string[],
    t: vi.fn((key: string, _values?: Record<string, unknown>) => key),
  };
});
vi.mock("@/plugins/registry", () => ({
  useInstalledPlugins: () => [fixture.plugin, { ...fixture.plugin, serverId: "dev" }],
}));
vi.mock("@/components/ui/menu", () => ({ useMenuContext: () => ({ open: true }) }));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => fixture.lean }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({
      sessions: {
        host: { serverInfo: { desktopManaged: fixture.desktopManaged } },
        dev: { serverInfo: {} },
      },
    }),
}));
vi.mock("./factory-instructions", () => ({ openFactoryInstructions: vi.fn() }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "host", label: "Studio Mac" }],
  getHostRuntimeStore: () => ({
    getClient: (serverId: string) => {
      fixture.clients.push(serverId);
      return {
        getCheckoutStatus: fixture.checkout,
        getLastServerInfoMessage: () => ({ features: { factoryLeanSetup: fixture.setup } }),
      };
    },
  }),
}));
vi.mock("@/execution-installation/client", () => ({
  requestInstallationOwner: fixture.ownerInvoke,
}));
vi.mock("@/execution-installation/panel", () => ({
  useInstallationOwnerAccess: () => ({ status: fixture.ownerStatus }),
}));
vi.mock("@/execution-installation/policy", () => ({
  readExecutionInstallation: () => fixture.installation,
  installationHostServerId: () =>
    fixture.installation?.environments.find((env) => env.kind === "host")?.serverId ?? null,
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: fixture.openExternal }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: fixture.error }) }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: fixture.confirm }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: fixture.t }) }));
vi.mock("./project-menu-item", () => ({
  ProjectMenuItem: ({
    children,
    disabled,
    onSelect,
  }: React.PropsWithChildren<{ disabled?: boolean; onSelect?: () => void }>) => (
    <button type="button" disabled={disabled} onClick={onSelect}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    disabled,
    onPress,
  }: React.PropsWithChildren<{ disabled?: boolean; onPress?: () => void }>) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    footer,
  }: React.PropsWithChildren<{ footer?: React.ReactNode }>) => (
    <div>
      {children}
      {footer}
    </div>
  ),
}));
vi.mock("@/components/ui/action-footer", () => ({
  ActionFooter: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  ActionFooterLeading: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  ActionFooterTrailing: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock("@/components/ui/form-field", () => ({
  FormTextInput: ({
    initialValue,
    onChangeText,
    accessibilityLabel,
  }: {
    initialValue: string;
    onChangeText: (value: string) => void;
    accessibilityLabel: string;
  }) => {
    const change = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText(event.target.value),
      [onChangeText],
    );
    return <input aria-label={accessibilityLabel} defaultValue={initialValue} onChange={change} />;
  },
}));
const target = { serverId: "host", projectId: "project" };
/** The menu target with the project's folder on that server. */
const hostTarget = { ...target, projectPath: "/project" };
const off = {
  schemaVersion: 1,
  ...target,
  state: "off",
  repository: null,
  reason: null,
  roles: [],
  workers: { workerProfileId: null, reviewerProfileId: null },
};
beforeEach(() => {
  vi.stubGlobal("React", React);
  fixture.invoke.mockReset();
  fixture.checkout.mockReset();
  fixture.confirm.mockReset();
  fixture.t.mockClear();
  fixture.lean = false;
  fixture.setup = false;
  fixture.openExternal.mockReset();
  fixture.ownerInvoke.mockReset();
  fixture.ownerStatus = "unlocked";
  fixture.clients = [];
  fixture.desktopManaged = false;
  fixture.installation = {
    environments: [
      { kind: "host", serverId: "host" },
      { kind: "container", serverId: "dev" },
    ],
  };
});
afterEach(cleanup);
function actionsTree(
  showDialog = false,
  settingsTarget: { serverId: string; projectId: string; projectPath: string } = hostTarget,
  client = new QueryClient(),
) {
  return (
    <QueryClientProvider client={client}>
      <FactoryProjectActions surface="dropdown" settingsTarget={settingsTarget} />
      {showDialog ? <ProjectFactoryDialog /> : null}
    </QueryClientProvider>
  );
}
function renderActions(showDialog = false) {
  return render(actionsTree(showDialog));
}
it("shows a disabled loading item while reading Factory state", () => {
  fixture.invoke.mockReturnValue(new Promise(() => {}));
  renderActions();
  expect((screen.getByText("projectFactory.loading") as HTMLButtonElement).disabled).toBe(true);
  expect(fixture.invoke).toHaveBeenCalledWith("factory.project.get", { projectId: "project" });
});
it("shows a disabled error item when state cannot be read", async () => {
  fixture.invoke.mockRejectedValue(new Error("RPC unavailable"));
  renderActions();
  expect(((await screen.findByText("RPC unavailable")) as HTMLButtonElement).disabled).toBe(true);
});
it("shows the daemon's unavailable reason", async () => {
  fixture.invoke.mockResolvedValue({
    ...off,
    state: "unavailable",
    reason: "Factory requires credentials",
  });
  renderActions();
  expect(
    ((await screen.findByText("Factory requires credentials")) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(screen.queryByText("projectFactory.enableMenu")).toBeNull();
});
it.each(["off", "on", "paused"])("renders the %s actions", async (state) => {
  fixture.invoke.mockResolvedValue({ ...off, state });
  renderActions();
  const expected = state === "off" ? "enableMenu" : `${state === "on" ? "pause" : "resume"}Menu`;
  await screen.findByText(`projectFactory.${expected}`);
  if (state !== "off") expect(screen.getByText("projectFactory.disableMenu")).toBeTruthy();
  if (state === "paused") expect(screen.queryByText("projectFactory.pauseMenu")).toBeNull();
});
it("uses returned state after pausing", async () => {
  fixture.invoke
    .mockResolvedValueOnce({ ...off, state: "on" })
    .mockResolvedValueOnce({ ...off, state: "paused" });
  renderActions();
  fireEvent.click(await screen.findByText("projectFactory.pauseMenu"));
  await screen.findByText("projectFactory.resumeMenu");
  expect(fixture.invoke).toHaveBeenLastCalledWith("factory.project.pause", {
    projectId: "project",
  });
});
it("offers no Resume for a project another process holds, and re-checks before resuming", async () => {
  const drain = { id: "drain-1", reason: "drain before restart", pausedAt: "2026-11-07T12:00:00Z" };
  fixture.invoke.mockResolvedValueOnce({ ...off, state: "paused", drain });
  renderActions();
  await screen.findByText("sidebar.factoryCard.heldReason");
  expect(screen.queryByText("projectFactory.resumeMenu")).toBeNull();
  cleanup();
  // Paused by hand when the menu opened, but held by the time Resume is pressed.
  fixture.invoke
    .mockResolvedValueOnce({ ...off, state: "paused", drain: null })
    .mockResolvedValueOnce({ ...off, state: "paused", drain });
  renderActions();
  fireEvent.click(await screen.findByText("projectFactory.resumeMenu"));
  await screen.findByText("projectFactory.stopAll.nowHeld");
  expect(screen.queryByText("projectFactory.resumeMenu")).toBeNull();
  expect(fixture.invoke).not.toHaveBeenCalledWith("factory.project.resume", expect.anything());
  expect(fixture.confirm).not.toHaveBeenCalled();
});
it("opens the enable dialog from the off menu action", async () => {
  fixture.invoke.mockResolvedValue(off);
  renderActions(true);
  fireEvent.click(await screen.findByText("projectFactory.enableMenu"));
  await screen.findByLabelText("projectFactory.repository");
  expect((screen.getByText("projectFactory.enable") as HTMLButtonElement).disabled).toBe(true);
});
async function renderEnable() {
  const onResult = vi.fn();
  await act(async () => {
    await openFactoryDialog({
      ...target,
      projectPath: "/project",
      repository: null,
      action: "enable",
      invoke: fixture.invoke,
      onResult,
    });
  });
  render(<ProjectFactoryDialog />);
  return onResult;
}
it("disables confirmation for empty and invalid repositories and shows validation", async () => {
  await renderEnable();
  const confirm = screen.getByText("projectFactory.enable") as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("projectFactory.repository"), {
    target: { value: "invalid/repo/path" },
  });
  expect(screen.getByText("projectFactory.invalid")).toBeTruthy();
  expect(confirm.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("projectFactory.repository"), {
    target: { value: "owner/repo" },
  });
  expect(confirm.disabled).toBe(false);
});
it("prefills a GitHub remote and submits it through the plugin", async () => {
  fixture.checkout.mockResolvedValue({ remoteUrl: "git@github.com:owner/repo.git" });
  fixture.invoke.mockResolvedValue({ ...off, state: "on" });
  const onResult = await renderEnable();
  expect((screen.getByLabelText("projectFactory.repository") as HTMLInputElement).value).toBe(
    "owner/repo",
  );
  fireEvent.click(screen.getByText("projectFactory.enable"));
  await waitFor(() => expect(onResult).toHaveBeenCalled());
  expect(fixture.invoke).toHaveBeenCalledWith("factory.project.enable", {
    projectId: "project",
    repository: "owner/repo",
  });
});
it("keeps the enable dialog and repository open when the RPC fails", async () => {
  fixture.invoke.mockRejectedValue(new Error("Enable refused"));
  const onResult = await renderEnable();
  fireEvent.change(screen.getByLabelText("projectFactory.repository"), {
    target: { value: "owner/repo" },
  });
  fireEvent.click(screen.getByText("projectFactory.enable"));
  await screen.findByText("Enable refused");
  expect(onResult).not.toHaveBeenCalled();
  expect((screen.getByLabelText("projectFactory.repository") as HTMLInputElement).value).toBe(
    "owner/repo",
  );
});

it("offers Lean only when the daemon advertises it, and only while Factory is off", async () => {
  fixture.invoke.mockResolvedValue(off);
  renderActions();
  await screen.findByText("projectFactory.enableMenu");
  expect(screen.queryByText("projectFactory.enableLeanMenu")).toBeNull();
  cleanup();
  fixture.lean = true;
  renderActions();
  await screen.findByText("projectFactory.enableLeanMenu");
  cleanup();
  fixture.invoke.mockResolvedValue({ ...off, state: "on" });
  renderActions();
  await screen.findByText("projectFactory.pauseMenu");
  expect(screen.queryByText("projectFactory.enableLeanMenu")).toBeNull();
});

it("sends mode lean explicitly for the named repository and says where Builders run", async () => {
  fixture.lean = true;
  fixture.checkout.mockResolvedValue({ remoteUrl: "git@github.com:owner/repo.git" });
  fixture.invoke
    .mockResolvedValueOnce(off)
    .mockResolvedValueOnce({ ...off, state: "on", mode: "lean", repository: "owner/repo" });
  renderActions(true);
  fireEvent.click(await screen.findByText("projectFactory.enableLeanMenu"));
  await screen.findByTestId("factory-lean-where");
  expect(fixture.invoke).not.toHaveBeenCalledWith("factory.lean.config.read", expect.anything());
  expect(screen.getByTestId("factory-lean-project")).toBeTruthy();
  // The consent names the receiving server, the verified Host, and the repository.
  expect(fixture.t).toHaveBeenCalledWith("projectFactory.leanWhereHost", {
    server: "Studio Mac",
    repository: "owner/repo",
  });
  fireEvent.click(screen.getByText("projectFactory.enableLean"));
  await screen.findByText("projectFactory.leanOn");
  expect(fixture.invoke).toHaveBeenLastCalledWith("factory.project.enable", {
    projectId: "project",
    repository: "owner/repo",
    mode: "lean",
  });
});

it("reads back a paused lean project and keeps Resume beside it", async () => {
  fixture.invoke.mockResolvedValue({ ...off, state: "paused", mode: "lean", repository: "o/r" });
  renderActions();
  expect(
    ((await screen.findByText("projectFactory.leanPaused")) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(screen.getByText("projectFactory.resumeMenu")).toBeTruthy();
  expect(screen.queryByText("projectFactory.instructions")).toBeNull();
});

it("keeps the later project's dialog when an earlier remote lookup finishes last", async () => {
  let finishFirst: (status: { remoteUrl: string }) => void = () => {};
  fixture.checkout
    .mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)))
    .mockResolvedValueOnce({ remoteUrl: "git@github.com:owner/second.git" });
  const open = (projectId: string) =>
    openFactoryDialog({
      serverId: "host",
      projectId,
      projectPath: `/${projectId}`,
      repository: null,
      action: "enable",
      mode: "lean",
      invoke: fixture.invoke,
      onResult: vi.fn(),
    });
  await act(async () => {
    const first = open("first");
    await open("second");
    finishFirst({ remoteUrl: "git@github.com:owner/first.git" });
    await first;
  });
  render(<ProjectFactoryDialog />);
  expect((screen.getByLabelText("projectFactory.repository") as HTMLInputElement).value).toBe(
    "owner/second",
  );
});

const baseCommit = "a".repeat(40);
const mergedCommit = "b".repeat(40);
const savedPolicy = {
  schema: "vorteo-factory",
  version: 1,
  order: ["primary/project"],
  builder: { provider: "existing-provider" },
  reviewer: { provider: "existing-reviewer" },
  futureSetting: { keep: true },
};
const leanPolicy = { ...savedPolicy, mode: "lean" };

function policyRead(proposalMode: "app" | "github", merged: boolean) {
  const value = merged ? leanPolicy : savedPolicy;
  const commit = merged ? mergedCommit : baseCommit;
  return {
    repository: "owner/repo",
    defaultBranch: "main",
    proposalMode,
    activationBlock: null,
    file: JSON.stringify(value),
    commit,
    effective: {
      value,
      fromFile: Object.keys(value),
      defaults: [],
      notUnderstood: [],
      sectionErrors: [],
      source: { path: ".github/vorteo-factory.json", commit },
    },
    installations: [],
  };
}

async function openLeanSetup() {
  fixture.lean = true;
  fixture.setup = true;
  fixture.checkout.mockResolvedValue({ remoteUrl: "git@github.com:owner/repo.git" });
  renderActions(true);
  fireEvent.click(await screen.findByText("projectFactory.enableLeanMenu"));
  await screen.findByText("factorySetup.checkPolicy");
}

function setupConfirmation() {
  return screen.getByRole("button", { name: "projectFactory.enableLean" }) as HTMLButtonElement;
}

it("hands fresh policy to the owner on GitHub, then enables the matching repository once", async () => {
  let merged = false;
  let placementApproved = false;
  let finishEnable: (result: unknown) => void = () => {};
  const enableResponse = new Promise((resolve) => {
    finishEnable = resolve;
  });
  fixture.invoke.mockImplementation(async (method: string) => {
    if (method === "factory.project.get") return off;
    if (method === "factory.lean.config.read") {
      const read = policyRead("github", merged);
      if (merged)
        return { ...read, activationBlock: placementApproved ? null : "Review runner placement" };
      return {
        ...read,
        file: null,
        installations: [{ id: "host/project", friendlyName: null, seenAs: ["this"] }],
      };
    }
    if (method === "factory.project.enable") return enableResponse;
    throw new Error(`Unexpected RPC ${method}`);
  });

  await openLeanSetup();
  const confirm = setupConfirmation();
  const editor = await screen.findByText("factorySetup.openGitHubEditor");
  expect(confirm.disabled).toBe(true);
  expect(JSON.parse(screen.getByText(/"host\/project"/).textContent ?? "")).toEqual({
    schema: "vorteo-factory",
    version: 1,
    mode: "lean",
    order: ["host/project"],
  });
  fireEvent.click(editor);
  expect(fixture.openExternal).toHaveBeenCalledExactlyOnceWith(
    "https://github.com/owner/repo/new/main?filename=.github%2Fvorteo-factory.json",
  );

  fireEvent.click(screen.getByText("factorySetup.checkPolicy"));
  await screen.findByText("factorySetup.openGitHubEditor");
  expect(confirm.disabled).toBe(true);
  merged = true;
  fireEvent.click(screen.getByText("factorySetup.checkPolicy"));
  await screen.findByText("Review runner placement");
  expect(confirm.disabled).toBe(true);
  placementApproved = true;
  fireEvent.click(screen.getByText("factorySetup.checkPolicy"));
  await screen.findByText("factorySetup.policyReady");

  const repository = screen.getByLabelText("projectFactory.repository");
  fireEvent.change(repository, { target: { value: "other/repo" } });
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  fireEvent.change(repository, { target: { value: "owner/repo" } });
  expect(confirm.disabled).toBe(false);
  act(() => {
    fireEvent.click(confirm);
    fireEvent.click(confirm);
  });
  expect(confirm.disabled).toBe(true);
  expect(
    fixture.invoke.mock.calls.filter(([method]) => method === "factory.project.enable"),
  ).toEqual([
    [
      "factory.project.enable",
      {
        projectId: "project",
        repository: "owner/repo",
        mode: "lean",
        approvedPolicy: { branch: "main", commit: mergedCommit },
      },
    ],
  ]);
  expect(fixture.invoke).not.toHaveBeenCalledWith("factory.lean.config.propose", expect.anything());
  await act(async () =>
    finishEnable({ ...off, state: "on", mode: "lean", repository: "owner/repo" }),
  );
  await screen.findByText("projectFactory.leanOn");
});

it("retries the exact pinned policy after a lost response and preserves assignments and profiles", async () => {
  fixture.ownerStatus = "locked";
  fixture.ownerInvoke.mockRejectedValueOnce(new Error("Response lost")).mockResolvedValueOnce({
    output: { pullRequest: 42, url: "https://github.com/owner/repo/pull/42" },
  });
  fixture.invoke.mockImplementation(async (method: string) => {
    if (method === "factory.project.get") return off;
    if (method === "factory.lean.config.read") return policyRead("app", false);
    throw new Error(`Unexpected RPC ${method}`);
  });

  await openLeanSetup();
  const confirm = setupConfirmation();
  await screen.findByText("factorySetup.unlockOwner");
  expect(screen.queryByText("factorySetup.propose")).toBeNull();
  expect(fixture.ownerInvoke).not.toHaveBeenCalled();
  fixture.ownerStatus = "unlocked";
  fireEvent.click(screen.getByText("factorySetup.checkPolicy"));
  fireEvent.click(await screen.findByText("factorySetup.propose"));
  await screen.findByText("Response lost");
  fireEvent.click(screen.getByText("factorySetup.propose"));
  fireEvent.click(await screen.findByText("factorySetup.reviewProposal"));
  expect(fixture.openExternal).toHaveBeenCalledExactlyOnceWith(
    "https://github.com/owner/repo/pull/42",
  );
  const request = {
    projectId: "project",
    repository: "owner/repo",
    baseCommit,
    defaultBranch: "main",
    content: JSON.stringify(leanPolicy, null, 2) + "\n",
  };
  expect(fixture.ownerInvoke.mock.calls).toEqual([
    ["factory/lean", "", { method: "factory.lean.config.propose", input: request }],
    ["factory/lean", "", { method: "factory.lean.config.propose", input: request }],
  ]);
  expect(confirm.disabled).toBe(true);
  expect(fixture.invoke).not.toHaveBeenCalledWith("factory.project.enable", expect.anything());
});

it("in an installation offers Lean only from the Host, reading its own checkout path", async () => {
  fixture.lean = true;
  // Dev: enabling there would claim the repository's home for Dev and block the Host.
  fixture.invoke.mockResolvedValue({ ...off, serverId: "dev" });
  render(
    actionsTree(false, { serverId: "dev", projectId: "project", projectPath: "/home/paseo/dev" }),
  );
  await screen.findByText("projectFactory.enableMenu");
  expect(screen.queryByText("projectFactory.enableLeanMenu")).toBeNull();
  cleanup();
  fixture.checkout.mockResolvedValue({ remoteUrl: "git@github.com:owner/host.git" });
  fixture.invoke.mockResolvedValue(off);
  render(actionsTree(true, { ...target, projectPath: "/Users/owner/host-checkout" }));
  fireEvent.click(await screen.findByText("projectFactory.enableLeanMenu"));
  await screen.findByTestId("factory-lean-where");
  // Setup may read the Host more than once; every read must address the Host, never Dev.
  expect(fixture.clients.length).toBeGreaterThan(0);
  expect(new Set(fixture.clients)).toEqual(new Set(["host"]));
  expect(fixture.checkout).toHaveBeenCalledWith("/Users/owner/host-checkout");
  expect((screen.getByLabelText("projectFactory.repository") as HTMLInputElement).value).toBe(
    "owner/host",
  );
});

it("keeps a Dev Lean project's readback and Resume while offering no Lean enable", async () => {
  fixture.lean = true;
  fixture.invoke.mockResolvedValue({ ...off, serverId: "dev", state: "paused", mode: "lean" });
  render(actionsTree(false, { serverId: "dev", projectId: "project", projectPath: "/project" }));
  await screen.findByText("projectFactory.leanPaused");
  expect(screen.getByText("projectFactory.resumeMenu")).toBeTruthy();
});

it("a project saved off in Lean offers only the explicit Lean action", async () => {
  fixture.lean = true;
  fixture.invoke.mockResolvedValue({ ...off, mode: "lean", repository: "owner/repo" });
  renderActions();
  await screen.findByText("projectFactory.enableLeanMenu");
  expect(screen.queryByText("projectFactory.enableMenu")).toBeNull();
  cleanup();
  // Without Lean on the daemon, a saved Lean project offers no turn-on action at all.
  fixture.lean = false;
  fixture.invoke.mockResolvedValue({ ...off, mode: "lean" });
  renderActions();
  await waitFor(() => expect(fixture.invoke).toHaveBeenCalled());
  expect(screen.queryByText("projectFactory.enableMenu")).toBeNull();
  expect(screen.queryByText("projectFactory.enableLeanMenu")).toBeNull();
});

it("a menu switched from project A to B shows neither A's state nor A's late pause", async () => {
  let finishPause: (state: unknown) => void = () => {};
  fixture.invoke.mockImplementation((method: string, input: { projectId: string }) => {
    if (method === "factory.project.pause")
      return new Promise((resolve) => (finishPause = resolve));
    // A reads as on; B's read never answers, so anything B shows came from A.
    return input.projectId === "a"
      ? Promise.resolve({ ...off, projectId: "a", state: "on" })
      : new Promise(() => {});
  });
  const client = new QueryClient();
  const view = render(
    actionsTree(false, { serverId: "host", projectId: "a", projectPath: "/a" }, client),
  );
  fireEvent.click(await screen.findByText("projectFactory.pauseMenu"));
  view.rerender(
    actionsTree(false, { serverId: "host", projectId: "b", projectPath: "/b" }, client),
  );
  expect(screen.queryByText("projectFactory.pauseMenu")).toBeNull();
  expect(screen.getByText("projectFactory.loading")).toBeTruthy();
  await act(async () => finishPause({ ...off, projectId: "a", state: "paused" }));
  expect(screen.queryByText("projectFactory.resumeMenu")).toBeNull();
  expect(screen.getByText("projectFactory.loading")).toBeTruthy();
});

it("without the installation descriptor says Lean is unverified and offers no Lean enable", async () => {
  fixture.lean = true;
  fixture.installation = null;
  fixture.invoke.mockResolvedValue(off);
  renderActions();
  await screen.findByText("projectFactory.enableMenu");
  expect(screen.getByText("projectFactory.leanUnverified")).toBeTruthy();
  expect(screen.queryByText("projectFactory.enableLeanMenu")).toBeNull();
});

it("offers Lean on a verified standalone daemon and describes that computer", async () => {
  fixture.lean = true;
  fixture.installation = null;
  fixture.desktopManaged = true;
  fixture.checkout.mockResolvedValue({ remoteUrl: "git@github.com:owner/solo.git" });
  fixture.invoke.mockResolvedValue(off);
  renderActions(true);
  expect(screen.queryByText("projectFactory.leanUnverified")).toBeNull();
  fireEvent.click(await screen.findByText("projectFactory.enableLeanMenu"));
  await screen.findByTestId("factory-lean-where");
  expect(fixture.t).toHaveBeenCalledWith("projectFactory.leanWhereStandalone", {
    server: "Studio Mac",
    repository: "owner/solo",
  });
});

it("makes no remote lookup when the target has no folder, and keeps manual entry", async () => {
  fixture.lean = true;
  fixture.invoke.mockResolvedValue(off);
  // A Host-only project seen from an app whose local daemon is Dev: the Host's folder is unknown.
  render(actionsTree(true, { ...target, projectPath: "" }));
  fireEvent.click(await screen.findByText("projectFactory.enableLeanMenu"));
  await screen.findByTestId("factory-lean-where");
  expect(fixture.checkout).not.toHaveBeenCalled();
  const field = screen.getByLabelText("projectFactory.repository") as HTMLInputElement;
  expect(field.value).toBe("");
  const confirm = screen.getByText("projectFactory.enableLean") as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.change(field, { target: { value: "not a repo" } });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(field, { target: { value: "fixture/lean-browser" } });
  expect((screen.getByText("projectFactory.enableLean") as HTMLButtonElement).disabled).toBe(false);
});
