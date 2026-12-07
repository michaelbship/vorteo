import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { InstallationUpgrade, UpgradeStatus } from "@getpaseo/protocol/installation-upgrades";
import { healthCardAnchorId } from "@/execution-installation/health-cards";
import { InstallationUpgradeSection } from "./installation-upgrade";

const actions = vi.hoisted(() => ({
  status: null as UpgradeStatus | null,
  decide: vi.fn(),
}));
// Only the hooks this section and its upgrade card import; the real panel is not loaded.
vi.mock("@/execution-installation/panel", () => ({ useInstallationOwnerClient: () => ({}) }));
vi.mock("@/execution-installation/use-installation-upgrades", () => {
  const idle = { mutate: vi.fn(), isPending: false, error: null };
  return {
    useInstallationUpgradeStatus: () => ({ data: actions.status }),
    useInstallationUpgradeActions: () => ({
      create: idle,
      changePolicy: idle,
      decide: { ...idle, mutate: actions.decide },
    }),
    useCoordinatorFollowStatus: () => ({ data: null }),
    useCoordinatorFollowActions: () => ({ request: idle, decide: idle }),
  };
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  actions.decide.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
});

const steps = ["snapshot", "fetch", "host", "coordinator", "dev"] as const;

// The owner's case on 7 December: the update check offered 26.12.700 and it failed at its
// snapshot step. It is the newest finished upgrade, so it is the one Installation status shows.
const failed: InstallationUpgrade = {
  id: "1e223cea-7381-4668-bd53-fd51996363e7",
  revision: "af2567be-01fa-463d-8d60-71f0cb043d43",
  release: "release-26.12.700",
  sourceCommit: "d".repeat(40),
  previousCommit: "9".repeat(40),
  createdAt: "2026-12-07T11:10:51.162Z",
  status: "failed",
  detail: "Release lacks installed changes: the histories conflict.",
  origin: "update-check",
  restart: "now",
  steps: steps.map((name) => ({
    name,
    status: name === "snapshot" ? ("failed" as const) : ("skipped" as const),
    detail: name === "snapshot" ? "The histories conflict." : "Not run.",
  })),
};

// Nothing has been installed since: the Host still runs the commit the upgrade started from.
const status: UpgradeStatus = {
  available: true,
  detail: "",
  repository: "terran-labs/vorteo",
  current: { sourceCommit: "9".repeat(40), release: null, version: "26.12.600" },
  container: true,
  upgrades: [failed],
  acknowledgesFailures: true,
};

test.each([1280, 390])(
  "a failed update still open offers Dismiss where Fix lands, at %ipx",
  async (width) => {
    await page.viewport(width, 900);
    actions.status = status;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<InstallationUpgradeSection update={undefined} />));
    // Fix on the Health row scrolls to this anchor and focuses its first control.
    const landing = document.getElementById(healthCardAnchorId("updates", "upgrades"));
    expect(landing).not.toBeNull();
    const dismiss = [...landing!.querySelectorAll<HTMLElement>('[role="button"], button')].find(
      (button) => button.textContent === "Dismiss",
    );
    expect(dismiss, "Dismiss where Fix lands").toBeDefined();
    const bounds = dismiss!.getBoundingClientRect();
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.right).toBeLessThanOrEqual(width);
    await act(async () => dismiss!.click());
    expect(actions.decide).toHaveBeenCalledWith({ upgrade: failed, decision: "acknowledge" });
  },
);
