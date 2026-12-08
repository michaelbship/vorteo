import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { SidebarStatusRows } from "@/components/sidebar/status-rows";
import { registerSettingsJump } from "@/screens/settings/settings-jump";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  confirm: vi.fn(async () => false),
  decide: vi.fn(),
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
  InstallationRestartBanner: () => null,
}));
vi.mock("@/execution-installation/maintenance-status", () => ({
  MaintenanceSidebarRow: () => null,
}));
vi.mock("@/sidebar-state/status", () => ({ SidebarSyncNotice: () => null }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirm }));
vi.mock("@/execution-installation/use-installation-upgrades", () => ({
  useCoordinatorFollowActions: vi.fn(),
  useCoordinatorFollowStatus: vi.fn(),
  useInstallationUpgradeStatus: () => ({
    data: {
      available: true,
      policy: { mode: "automatic", channel: "beta" },
      upgrades: [
        {
          id: "sample",
          release: "release-26.12.200-beta",
          status: "running",
          restart: "after-work",
          createdAt: "2026-12-03T12:00:00Z",
          steps: [],
        },
      ],
    },
  }),
  useInstallationUpgradeActions: () => ({ decide: { mutate: mocks.decide } }),
}));

it("keeps a running install accessible with no questions and opens status independently of approval", async () => {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const jump = vi.fn();
  const unregister = registerSettingsJump(jump);
  try {
    act(() => root.render(<SidebarStatusRows />));
    await expect
      .element(page.getByRole("button", { name: "Open questions" }))
      .not.toBeInTheDocument();
    const status = page.getByRole("button", { name: "View status" });
    act(() => root.render(<SidebarStatusRows surface="phone-settings" />));
    await status.click();
    expect(jump).toHaveBeenCalledWith({
      pane: "system.overview",
      settingId: "maintenance.updates.status",
      focus: true,
    });
    unregister();
    await status.click();
    expect(mocks.push).toHaveBeenCalledWith("/settings/system?setting=maintenance.updates.status");
    expect(mocks.confirm).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Install now" }).click();
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.decide).not.toHaveBeenCalled();
  } finally {
    unregister();
    act(() => root.unmount());
    node.remove();
  }
});
