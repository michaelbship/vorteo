import React, { act, useLayoutEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { View } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { CompactHeader } from "@/components/headers/compact-header";
import {
  SidebarFooterBlock,
  useReportSectionsEndRuleShown,
  useReportSectionsShown,
} from "@/components/sidebar/footer-rules";
import { publishMaintenanceSource } from "./maintenance-model-source";
import { MaintenancePhoneEntry, MaintenanceSidebarRow } from "./maintenance-status";
import type { InstallationPanelModel } from "./panel-model";

type InstallationPanelState = ReturnType<InstallationPanelModel["getState"]>;

vi.mock("expo-router", () => ({
  router: { back: vi.fn(), push: vi.fn() },
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/",
}));

beforeEach(() => vi.stubGlobal("React", React));

const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

function SectionsStub({ shown, endRuleShown }: { shown: boolean; endRuleShown: boolean }) {
  const reportShown = useReportSectionsShown();
  const reportEndRule = useReportSectionsEndRuleShown();
  useLayoutEffect(() => {
    reportShown?.(shown);
    reportEndRule?.(endRuleShown);
  }, [endRuleShown, reportEndRule, reportShown, shown]);
  return <View testID="collapsed-global-section" />;
}

function createPanelModel(state: InstallationPanelState): InstallationPanelModel {
  let current = state;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => current,
    update(next: InstallationPanelState) {
      current = next;
      for (const listener of listeners) listener();
    },
  } as unknown as InstallationPanelModel & { update: (next: InstallationPanelState) => void };
}

function makeState(options: { overdue?: boolean } = {}): InstallationPanelState {
  const now = Date.now();
  return {
    unlocked: true,
    jobs: [
      {
        id: "job-host-1",
        target: "host",
        status: "approved",
        reason: "Install update",
        requestedBy: "host-agent",
        createdAt: new Date(now - 20 * 60_000).toISOString(),
        approvedAt: new Date(now - 20 * 60_000).toISOString(),
        expiresAt: "9999-12-31T23:59:59.999Z",
        revision: "rev-1",
        whenIdle: true,
        finishCurrentTurns: true,
        update: {
          sourceCommit: "a".repeat(40),
          baseCommit: "b".repeat(40),
          sha256: "c".repeat(64),
          bytes: 1024,
        },
        step: "holding-turns",
        startedAt: new Date(now - 18 * 60_000).toISOString(),
        holdStartedAt: new Date(now - 18 * 60_000).toISOString(),
        holdDeadlineExceeded: options.overdue ?? false,
        impact: {
          target: "host",
          agents: [{ id: "agent-1", title: "Blocked thread", status: "running" }],
          pendingStarts: 0,
          checkedAt: new Date(now).toISOString(),
          idleRestartSupported: true,
        },
      },
    ],
    serviceQueue: { jobs: [] },
    restartSummary: {
      pending: 0,
      approved: 1,
      running: 0,
      failed: 0,
      jobs: [],
    },
    lastUpdatedAt: now,
  } as unknown as InstallationPanelState;
}

const PHONE_SAFE_AREA_METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function mount(node: ReactNode): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  // The header's menu button reads pending archives through the app's query client.
  const queryClient = new QueryClient();
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <SafeAreaProvider initialMetrics={PHONE_SAFE_AREA_METRICS}>{node}</SafeAreaProvider>
      </QueryClientProvider>,
    );
  });
  return container;
}

describe("MaintenancePhoneBar", () => {
  it("renders directly below the top mobile toolbar and surfaces overdue status", async () => {
    await page.viewport(390, 844);
    const model = createPanelModel(makeState({ overdue: false }));
    publishMaintenanceSource({ model, servers: { host: "srv-host" } });

    const container = mount(
      <MaintenancePhoneEntry enabled>
        <View>
          <CompactHeader
            navigation="menu"
            title="Workspace Title"
            titleTestID="compact-header-title"
          />
        </View>
      </MaintenancePhoneEntry>,
    );

    const titleEl = container.querySelector('[data-testid="compact-header-title"]');
    const barEl = container.querySelector('[data-testid="phone-maintenance-status"]');
    const phoneSpinner = container.querySelector('[data-testid="phone-maintenance-spinner"]');
    expect(titleEl).not.toBeNull();
    expect(barEl).not.toBeNull();
    expect(phoneSpinner).not.toBeNull();

    const titleRect = titleEl!.getBoundingClientRect();
    const barRect = barEl!.getBoundingClientRect();
    expect(barRect.top).toBeGreaterThanOrEqual(titleRect.bottom);
    expect(barEl!.textContent).toContain("Host update: Waiting for 1 turn to finish");
    expect(barEl!.textContent).not.toContain("past deadline");

    const overdueModel = createPanelModel(makeState({ overdue: true }));
    act(() => {
      publishMaintenanceSource({ model: overdueModel, servers: { host: "srv-host" } });
    });

    const overdueBar = container.querySelector('[data-testid="phone-maintenance-status"]');
    expect(overdueBar?.textContent).toContain("past deadline");
  });

  it("shows past deadline in the sidebar row when a turn hold is overdue", async () => {
    await page.viewport(390, 844);
    const model = createPanelModel(makeState({ overdue: true }));
    publishMaintenanceSource({ model, servers: { host: "srv-host" } });

    const container = mount(<MaintenanceSidebarRow />);
    const row = container.querySelector('[data-testid="sidebar-maintenance-status"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toContain("past deadline");
  });

  it("draws a top cut line only when scrolling content sits above, and shows a spinner only while active", async () => {
    await page.viewport(1280, 800);
    const model = createPanelModel(makeState({ overdue: false }));
    publishMaintenanceSource({ model, servers: { host: "srv-host" } });

    // Without scrolling content above, no static horizontal rules are drawn.
    const container = mount(
      <SidebarFooterBlock topScrollRule={false}>
        <SectionsStub shown endRuleShown={false} />
        <MaintenanceSidebarRow />
      </SidebarFooterBlock>,
    );

    expect(container.querySelector('[data-testid="sidebar-footer-top-rule"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-maintenance-rule"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-maintenance-status"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-maintenance-spinner"]')).not.toBeNull();

    // When the list above overflows and scrolls underneath, one cut line renders at the top edge.
    const containerWithScrollAbove = mount(
      <SidebarFooterBlock topScrollRule>
        <SectionsStub shown endRuleShown={false} />
        <MaintenanceSidebarRow />
      </SidebarFooterBlock>,
    );
    expect(
      containerWithScrollAbove.querySelectorAll('[data-testid="sidebar-footer-top-rule"]'),
    ).toHaveLength(1);
    expect(
      containerWithScrollAbove.querySelector('[data-testid="sidebar-maintenance-rule"]'),
    ).toBeNull();

    // Once the operation succeeds and enters the brief finished state, omit the spinner.
    const finishedState = makeState({ overdue: false });
    const succeededJobs = finishedState.jobs.map((job) =>
      Object.assign({}, job, {
        status: "succeeded" as const,
        finishedAt: new Date().toISOString(),
      }),
    );
    const succeededState = {
      ...finishedState,
      jobs: succeededJobs,
    } as unknown as InstallationPanelState;
    act(() => {
      (model as unknown as { update: (next: InstallationPanelState) => void }).update(
        succeededState,
      );
    });
    expect(
      container.querySelector('[data-testid="sidebar-maintenance-status"]')?.textContent,
    ).toContain("Host update finished");
    expect(container.querySelector('[data-testid="sidebar-maintenance-spinner"]')).toBeNull();
  });
});
