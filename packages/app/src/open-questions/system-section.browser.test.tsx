import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { SidebarStatusRows } from "@/components/sidebar/status-rows";
import { registerSettingsJump } from "@/screens/settings/settings-jump";
import { usePanelStore } from "@/stores/panel-store";

// "System needs attention" as a foldable sidebar section holding the waiting Vorteo update
// (11 December, design A). Until then the update card sat below Open questions, always open.

const NOTES_URL = "https://example.com/releases/26.12.900";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  confirm: vi.fn(async () => false),
  decide: vi.fn(),
  openUrl: vi.fn(async () => undefined),
  openHealth: vi.fn(),
  attention: {
    items: [] as Array<Record<string, unknown>>,
    count: 0,
    label: "System needs attention (0)",
    locked: false,
  },
  upgrade: {} as Record<string, unknown>,
}));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: vi.fn() }));
vi.mock("./card", () => ({
  OpenQuestion: () => null,
  useQuestionAnswer: vi.fn(),
  useQuestionDismiss: vi.fn(),
}));
vi.mock("./expanded-modal", () => ({ ExpandedOpenQuestionsModal: () => null }));
vi.mock("@/previews/global-live-previews-card", () => ({ GlobalLivePreviewsCard: () => null }));
vi.mock("./approval-item", () => ({ ApprovalItem: () => null }));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => [] }));
vi.mock("@/stores/session-store", () => ({ useSessionStore: () => [] }));
vi.mock("@/hooks/use-archive-agent", () => ({
  selectPendingArchiveAgentIds: () => [],
  usePendingArchiveState: () => ({}),
}));
vi.mock("@/execution-installation/panel", () => ({
  useInstallationOwnerClient: () => ({}),
  useInstallationSystemModel: () => null,
  InstallationRestartBanner: () => null,
  SYSTEM_ATTENTION_ICON: null,
  useSystemAttention: () => mocks.attention,
  useOpenSystemHealth: () => mocks.openHealth,
}));
vi.mock("@/execution-installation/maintenance-status", () => ({
  MaintenanceSidebarRow: () => null,
}));
vi.mock("@/sidebar-state/status", () => ({ SidebarSyncNotice: () => null }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirm }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: mocks.openUrl }));
vi.mock("@/execution-installation/use-installation-upgrades", () => ({
  useCoordinatorFollowActions: vi.fn(),
  useCoordinatorFollowStatus: vi.fn(),
  useInstallationUpgradeStatus: () => ({
    data: {
      available: true,
      policy: { mode: "manual", channel: "beta" },
      upgrades: [mocks.upgrade],
    },
  }),
  useInstallationUpgradeActions: () => ({ decide: { mutate: mocks.decide } }),
}));

function pending(release: string) {
  return {
    id: `pending-${release}`,
    release,
    status: "pending",
    restart: "after-work",
    createdAt: "2026-12-11T08:00:00Z",
    steps: [],
    notes: {
      summary: "Faster sidebar and a quieter update card.",
      security: false,
      charterChanges: [],
      url: NOTES_URL,
    },
  };
}

let root: Root | undefined;
let node: HTMLDivElement | undefined;

beforeEach(async () => {
  for (const mock of [mocks.push, mocks.confirm, mocks.decide, mocks.openUrl, mocks.openHealth]) {
    mock.mockClear();
  }
  mocks.attention = { items: [], count: 0, label: "System needs attention (0)", locked: false };
  mocks.upgrade = pending("release-26.12.900-beta");
  // Every test starts with the section open, as on a new device.
  usePanelStore.getState().setSupportingCardExpanded("globalSystem" as never, true, "sidebar");
  await page.viewport(1280, 800);
  node = document.createElement("div");
  node.style.width = "300px";
  document.body.append(node);
  root = createRoot(node);
});

afterEach(() => {
  act(() => root?.unmount());
  node?.remove();
});

const updateCard = () =>
  node!.querySelector<HTMLElement>('[data-testid="global-installation-update-question"]');
const byTestId = (id: string) => node!.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** Folded means the body around the card no longer takes input and has closed to no height. */
async function expectFolded(card: HTMLElement | null) {
  expect(card).not.toBeNull();
  const body = card!.closest<HTMLElement>("[inert]");
  expect(body).not.toBeNull();
  await expect.poll(() => body!.getBoundingClientRect().height).toBe(0);
}

async function fold() {
  await page.getByTestId("global-system-card-toggle").click();
}

it("folding hides the install card without skipping or deciding the release", async () => {
  act(() => root!.render(<SidebarStatusRows />));
  await expect.element(page.getByRole("button", { name: "Skip this release" })).toBeVisible();
  expect(updateCard()?.closest("[inert]")).toBeNull();

  await fold();
  await expectFolded(updateCard());
  expect(mocks.decide).not.toHaveBeenCalled();
  expect(mocks.confirm).not.toHaveBeenCalled();
  // Still waiting: opening the section again shows the same question.
  await page.getByTestId("global-system-card-toggle").click();
  await expect.element(page.getByRole("button", { name: "Skip this release" })).toBeVisible();
  expect(updateCard()?.closest("[inert]")).toBeNull();
});

it("shows an Update ready tag and the unchanged badge only while folded", async () => {
  mocks.attention = {
    items: [],
    count: 1,
    label: "System needs attention (1)",
    locked: false,
  };
  act(() => root!.render(<SidebarStatusRows />));
  await expect.element(page.getByTestId("global-system-card-count")).toHaveTextContent("1");
  expect(byTestId("global-system-update-ready")).toBeNull();

  await fold();
  await expect.element(page.getByTestId("global-system-update-ready")).toBeVisible();
  await expect
    .element(page.getByTestId("global-system-update-ready"))
    .toHaveTextContent("Update ready");
  await expect.element(page.getByTestId("global-system-card-count")).toHaveTextContent("1");
});

it("stays folded when a newer release arrives", async () => {
  act(() => root!.render(<SidebarStatusRows />));
  await fold();
  await expectFolded(updateCard());

  mocks.upgrade = pending("release-26.12.950-beta");
  act(() => root!.render(<SidebarStatusRows key="newer" />));
  await expect
    .element(page.getByText("Install Vorteo 26.12.950 beta?", { exact: true }))
    .toBeInTheDocument();
  await expectFolded(updateCard());
  await expect.element(page.getByTestId("global-system-update-ready")).toBeVisible();
});

it("keeps every action on the handler it had", async () => {
  const jump = vi.fn();
  const unregister = registerSettingsJump(jump);
  try {
    act(() => root!.render(<SidebarStatusRows />));
    // The compact card: title, one summary line, one muted line of facts.
    await expect
      .element(page.getByTestId("global-installation-update-summary"))
      .toHaveTextContent("Faster sidebar and a quieter update card.");
    await expect
      .element(page.getByTestId("global-installation-update-facts"))
      .toHaveTextContent(/Restarts the Host .* safety snapshot first/);

    await page.getByRole("button", { name: "Install now" }).click();
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.decide).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Install after current work" }).click();
    expect(mocks.decide).toHaveBeenLastCalledWith({
      upgrade: mocks.upgrade,
      decision: "approve-after-work",
    });
    await page.getByRole("button", { name: "Skip this release" }).click();
    expect(mocks.decide).toHaveBeenLastCalledWith({ upgrade: mocks.upgrade, decision: "reject" });

    await page.getByRole("button", { name: "Release notes" }).click();
    expect(mocks.openUrl).toHaveBeenCalledWith(NOTES_URL);

    await page.getByRole("button", { name: "View status" }).click();
    expect(jump).toHaveBeenCalledWith({
      pane: "system.overview",
      settingId: "maintenance.updates.status",
      focus: true,
    });

    // Details shows today's full text.
    await page.getByTestId("global-installation-update-details").click();
    await expect
      .element(page.getByText(/Restarts the Host daemon and replaces the coordinator/))
      .toBeVisible();

    await page.getByTestId("global-system-open-health").click();
    expect(mocks.openHealth).toHaveBeenCalledOnce();
  } finally {
    unregister();
  }
});

it("counts each thing once: no second update line and one System heading", async () => {
  mocks.attention = {
    items: [
      { id: "upgrades", label: "Vorteo updates", status: "1 waiting", count: 1, pane: "system" },
      {
        id: "storage",
        label: "Storage",
        status: "Disk nearly full",
        count: 1,
        pane: "system.overview",
        settingId: "maintenance.storage",
      },
    ],
    count: 2,
    label: "System needs attention (2)",
    locked: false,
  };
  const jump = vi.fn(() => true);
  const unregister = registerSettingsJump(jump);
  try {
    act(() => root!.render(<SidebarStatusRows />));
    await expect.element(page.getByTestId("global-system-card-count")).toHaveTextContent("2");
    expect(
      node!.querySelectorAll('[data-testid="global-installation-update-question"]'),
    ).toHaveLength(1);
    expect(byTestId("global-system-line-upgrades")).toBeNull();
    expect(byTestId("global-open-questions-card")).toBeNull();
    expect(node!.textContent!.split("System needs attention").length - 1).toBe(1);

    await page.getByTestId("global-system-line-storage").click();
    expect(jump).toHaveBeenCalledWith({
      pane: "system.overview",
      settingId: "maintenance.storage",
      focus: true,
    });
  } finally {
    unregister();
  }
});
