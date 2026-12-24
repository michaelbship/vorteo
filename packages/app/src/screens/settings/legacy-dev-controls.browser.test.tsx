import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { DevEnvironmentStatus } from "@getpaseo/protocol/dev-environment";

const fixture = vi.hoisted(() => ({
  readDev: vi.fn<() => Promise<DevEnvironmentStatus>>(),
  changeDev: vi.fn<(input: unknown) => Promise<DevEnvironmentStatus>>(),
  retireExecutionEnvironment: vi.fn<(serverId: string) => Promise<void>>(() => Promise.resolve()),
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
  getHostRuntimeStore: () => ({
    retireExecutionEnvironment: (serverId: string) => fixture.retireExecutionEnvironment(serverId),
  }),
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
  fixture.retireExecutionEnvironment.mockReset();
  fixture.retireExecutionEnvironment.mockResolvedValue(undefined);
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

test("a blocked move can retry without excluding conflicts or retiring Dev", async () => {
  const { DevMigrationWizard } =
    await vi.importActual<typeof import("./dev-migration-wizard")>("./dev-migration-wizard");
  const previous: DevEnvironmentStatus = {
    state: "active",
    revision: "previous",
    capabilities: { recoverLegacyHistory: true, excludeAllConflicts: true, stopContainer: true },
    migration: {
      stage: "migrated",
      result: {
        conversationsMigrated: 69,
        conversationsSkipped: 0,
        journalsMigrated: 34,
        uploadsMigrated: 74,
        creationsMigrated: 0,
        projectsMigrated: 0,
        schedulesMigrated: 0,
        providerFilesMigrated: 19,
        filesCopied: 199,
        filesSkipped: 2034,
        bytesCopied: 1024,
        symlinksRejected: 0,
        cwdRemapped: 8,
        conflictsCount: 586,
        conflictPaths: ["agents/unmapped.json"],
      },
    },
  };
  const moved = {
    ...previous,
    revision: "staged",
    migration: {
      stage: "migrated" as const,
      result: {
        ...previous.migration!.result!,
        conflictsCount: 0,
        conflictPaths: [],
        registryImportPending: true,
      },
    },
  };
  fixture.readDev.mockResolvedValue(previous);
  fixture.changeDev
    .mockResolvedValueOnce({ ...previous, revision: "fresh" })
    .mockResolvedValueOnce(moved);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<DevMigrationWizard visible onClose={vi.fn()} />);
  });
  await expect.element(page.getByTestId("dev-migration-retry")).toBeVisible();
  expect(document.querySelector('[data-testid="dev-migration-delete-container"]')).toBeNull();
  expect(document.querySelector('[data-testid="dev-migration-leave-out-conflicts"]')).toBeNull();
  await page.getByTestId("dev-migration-show-details").click();
  await expect.element(page.getByTestId("dev-migration-leave-out-conflicts")).toBeVisible();
  await page.getByTestId("dev-migration-retry").click();
  expect(fixture.changeDev).not.toHaveBeenCalled();
  await page.getByTestId("dev-migration-run-move").click();
  await expect
    .poll(() => fixture.changeDev.mock.calls)
    .toEqual([
      [{ action: "inspect-migration", revision: "previous" }],
      [{ action: "migrate-data", revision: "fresh", recoverLegacyHistory: true }],
    ]);
  await expect.element(page.getByTestId("dev-migration-check-import")).toBeVisible();
  expect(document.querySelector('[data-testid="dev-migration-delete-container"]')).toBeNull();

  const applied = {
    ...moved,
    revision: "applied",
    migration: {
      ...moved.migration,
      result: { ...moved.migration.result, registryImportPending: false },
    },
  };
  fixture.readDev.mockResolvedValue(applied);
  await page.getByTestId("dev-migration-check-import").click();
  fixture.changeDev
    .mockResolvedValueOnce({ ...applied, revision: "checked" })
    .mockResolvedValueOnce({ state: "removed", revision: "removed", environmentId: "srv_dev_old" });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  try {
    await page.getByTestId("dev-migration-delete-container").click();
    await expect
      .poll(() => fixture.changeDev.mock.calls.slice(2))
      .toEqual([
        [{ action: "inspect-migration", revision: "applied" }],
        [{ action: "remove", revision: "checked", confirmRemoval: true }],
      ]);
    await expect
      .poll(() => fixture.retireExecutionEnvironment.mock.calls)
      .toEqual([["srv_dev_old"]]);
  } finally {
    confirm.mockRestore();
  }
});
