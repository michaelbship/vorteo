import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { DevEnvironmentStatus } from "@getpaseo/protocol/dev-environment";

const fixture = vi.hoisted(() => ({
  readDev: vi.fn<() => Promise<DevEnvironmentStatus>>(),
  changeDev: vi.fn<(input: unknown) => Promise<DevEnvironmentStatus>>(),
  confirm: vi.fn<() => Promise<boolean>>(),
}));

const ownerClient = {
  devEnvironment: () => fixture.readDev(),
  changeDevEnvironment: (input: unknown) => fixture.changeDev(input),
};

vi.mock("@/execution-installation/panel", () => ({
  useInstallationOwnerClient: () => ownerClient,
}));

vi.mock("@/execution-installation/resource-exclusions", () => ({
  EnvironmentResourceExclusions: () => null,
}));

vi.mock("@/execution-installation/settings-status", () => ({
  InstallationSettingsStatus: () => null,
}));

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: () => fixture.confirm(),
}));

vi.mock("./dev-migration-wizard", () => ({
  DevMigrationWizard: () => null,
}));

vi.mock("./execution-nodes-section", () => ({
  ExecutionNodesSection: () => null,
}));

vi.mock("@/execution-installation/policy", () => ({
  readExecutionInstallation: () => ({
    installationId: "inst-1",
    environments: [{ kind: "host", serverId: "host-1", endpoint: "h.example.test", useTls: true }],
  }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "host-1", label: "Home Host" }],
  useHostRuntimeSnapshot: () => ({ connectionStatus: "online" }),
}));

vi.mock("@/navigation/settings-presentation", () => ({
  selectSettingsHost: vi.fn(),
  useSettingsHostSelection: () => "host-1",
}));

vi.mock("@/execution-installation/settings", () => ({
  useInstallationSettings: () => ({ data: null }),
}));

vi.mock("./settings-focus", () => ({
  useSettingsFocus: () => null,
}));

vi.mock("./host-page", () => ({
  HostSettingsPage: () => null,
}));

import { EnvironmentsSummary } from "./environments-page";

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  fixture.readDev.mockReset();
  fixture.changeDev.mockReset();
  fixture.confirm.mockReset();
  await page.viewport(1280, 800);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
});

async function mountWorkersPane() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<EnvironmentsSummary onHostRemoved={vi.fn()} />);
  });
  return container;
}

test("Workers legacy Dev card preserves Ignore, Resume, Retry, and confirmed Remove controls", async () => {
  const active: DevEnvironmentStatus = {
    state: "active",
    revision: "r1",
    containerName: "workshop-dev",
  };
  fixture.readDev.mockResolvedValue(active);
  fixture.changeDev
    .mockResolvedValueOnce({ ...active, state: "ignored", revision: "r2" })
    .mockResolvedValueOnce({ ...active, state: "removing", revision: "r3" })
    .mockResolvedValueOnce({ ...active, state: "active", revision: "r4" })
    .mockResolvedValueOnce({ state: "removed", revision: "r5" });
  fixture.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

  await mountWorkersPane();
  const choose = async (action: string) => {
    await page.getByTestId("settings-dev-environment-trigger").click();
    await page.getByTestId(`settings-dev-environment-${action}`).click();
  };

  await choose("ignore");
  await choose("resume");
  // State is now "removing", so Retry change must be available.
  await choose("retry");
  // Cancelled remove does not call changeDev; confirmed remove does.
  await choose("remove");
  expect(fixture.changeDev).toHaveBeenCalledTimes(3);
  await choose("remove");
  await expect
    .poll(() => fixture.changeDev.mock.calls.map(([input]) => input))
    .toEqual([
      { action: "ignore", revision: "r1" },
      { action: "resume", revision: "r2" },
      { action: "retry", revision: "r3" },
      { action: "remove", revision: "r4", confirmRemoval: true },
    ]);
  await expect
    .element(page.getByTestId("settings-dev-environment-trigger"))
    .toHaveTextContent("Removed");
});

test("Workers pane shows no legacy Dev card when Dev is not-installed", async () => {
  fixture.readDev.mockResolvedValue({ state: "not-installed", revision: "r0" });
  const el = await mountWorkersPane();
  await expect
    .poll(() => el.querySelector('[data-testid="settings-dev-environment-trigger"]'))
    .toBeNull();
  expect(el.querySelector('[data-testid="settings-legacy-dev-migration-card"]')).toBeNull();
});
