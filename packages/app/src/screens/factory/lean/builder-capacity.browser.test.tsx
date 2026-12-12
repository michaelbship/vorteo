import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";

import { BuilderCapacity } from "./builder-capacity";

// The shared style stub omits theme injection for wrapped components.
vi.mock("react-native-unistyles", async (original) => {
  const actual = await original<typeof import("react-native-unistyles")>();
  return {
    ...actual,
    withUnistyles: (
      Component: React.ComponentType<Record<string, unknown>>,
      mapTheme?: (
        theme: ReturnType<typeof actual.useUnistyles>["theme"],
      ) => Record<string, unknown>,
    ) =>
      function Bound(props: Record<string, unknown>) {
        const { theme } = actual.useUnistyles();
        return <Component {...mapTheme?.(theme)} {...props} />;
      },
  };
});
const owner = vi.hoisted(() => vi.fn(async () => ({ output: { runners: 2, heavyQueueLimit: 0 } })));
vi.mock("@/execution-installation/client", () => ({ requestInstallationOwner: owner }));
vi.mock("@/execution-installation/owner-access", () => ({
  useOwnerAccess: () => ({ status: "unlocked" }),
}));
vi.mock("@/execution-installation/policy", () => ({
  readExecutionInstallation: () => null,
  installationHostServerId: () => "m5",
}));
vi.mock("@/components/settings/owner-lock", () => ({ OwnerUnlockDialog: () => null }));
vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init() {} },
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "projectFactory.lean.capacity": "Maximum simultaneous Builders",
        "projectFactory.lean.capacityHint":
          "Applies to new issue work in this project on this Host (1–32).",
        "projectFactory.lean.capacityReadOnly": "This Host does not offer capacity editing.",
        "common.actions.save": "Save",
      })[key] ?? key,
  }),
}));

const readOnlyView = { machines: [] };
const editableView = { machines: [], localRunnerLimit: 1 };
const cardContext = {};

test("Builder capacity follows Host capabilities and saves the scoped limit at phone and desktop widths", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const client = new QueryClient();
  const render = (enabled: boolean) => {
    const view = enabled ? editableView : readOnlyView;
    return act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <BuilderCapacity serverId="m5" projectId="mira" view={view} />
        </QueryClientProvider>,
      ),
    );
  };
  try {
    for (const width of [390, 1440]) {
      await page.viewport(width, 900);
      await render(false);
      expect(el.textContent).toContain("This Host does not offer capacity editing.");
      expect(el.querySelector("input")).toBeNull();
      await render(true);
      const input = page.getByRole("textbox", { name: "Maximum simultaneous Builders" });
      await input.fill("2");
      const save = page.getByText("Save", { exact: true });
      const rect = save.element().getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.right).toBeLessThanOrEqual(width);
      await save.click();
      await vi.waitFor(() =>
        expect(owner).toHaveBeenCalledWith("factory/lean", "", {
          method: "factory.lean.local.set",
          input: { projectId: "mira", runners: 2 },
        }),
      );
      owner.mockClear();
    }
  } finally {
    act(() => root.unmount());
    el.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});

test("the issue board shows a queued issue on compact and wide screens", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { FactoryBoard } = await import("../overview-kit");
  const { factoryLanes } = await import("../overview-model");
  const lanes = factoryLanes([
    {
      number: 204,
      title: "Underwater optics",
      url: "https://example.test/issues/204",
      stage: "queued",
      label: "ready",
      agents: [],
      pr: null,
    },
  ]);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    for (const width of [390, 1440]) {
      await page.viewport(width, 900);
      await act(() =>
        root.render(<FactoryBoard key={width} lanes={lanes} context={cardContext} />),
      );
      await expect.element(page.getByTestId("factory-issue-204")).toBeVisible();
      if (width === 390) {
        await page.getByTestId("factory-lane-tab-building").click();
        await expect.element(page.getByTestId("factory-lane-building")).toBeVisible();
      } else {
        await expect.element(page.getByTestId("factory-lane-building")).toBeVisible();
      }
    }
  } finally {
    act(() => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});
