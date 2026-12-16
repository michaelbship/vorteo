import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { DevEnvironmentStatus } from "@getpaseo/protocol/dev-environment";

const fixture = vi.hoisted(() => ({
  readDev: vi.fn<() => Promise<DevEnvironmentStatus>>(),
  changeDev: vi.fn<(input: unknown) => Promise<DevEnvironmentStatus>>(),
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

vi.mock("./dev-migration-wizard", () => ({
  DevMigrationWizard: ({ visible }: { visible: boolean }) =>
    visible ? <div data-testid="wizard-open" /> : null,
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

test.each(["active", "ignored", "removing"] as const)(
  "the assistant handles %s containers without a direct lifecycle action",
  async (state) => {
    fixture.readDev.mockResolvedValue({ state, revision: "r1" });
    await mountWorkersPane();
    await page.getByTestId("settings-migrate-dev-btn").click();
    await expect.element(page.getByTestId("wizard-open")).toBeInTheDocument();
    expect(fixture.changeDev).not.toHaveBeenCalled();
  },
);

test("Workers pane shows no legacy Dev card when Dev is not-installed", async () => {
  fixture.readDev.mockResolvedValue({ state: "not-installed", revision: "r0" });
  const el = await mountWorkersPane();
  await expect
    .poll(() => el.querySelector('[data-testid="settings-dev-environment-trigger"]'))
    .toBeNull();
  expect(el.querySelector('[data-testid="settings-legacy-dev-migration-card"]')).toBeNull();
});
