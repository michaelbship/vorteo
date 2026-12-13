import React, { act, useCallback, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { FactoryBoard, type CardContext } from "../overview-kit";
import { factoryLanes, type FactoryIssue } from "../overview-model";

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

vi.mock("expo-router", () => ({
  usePathname: () => "/",
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  router: { push: vi.fn(), replace: vi.fn(), navigate: vi.fn() },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), navigate: vi.fn() }),
}));

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  document.body.innerHTML = "";
});

const INITIAL_ISSUES: FactoryIssue[] = [
  {
    number: 204,
    title: "Underwater optics: Depth of Field",
    url: "https://github.com/terran-labs/mira/issues/204",
    stage: "building",
    label: "running",
    pr: {
      number: 275,
      headSha: "a".repeat(40),
      url: "https://github.com/terran-labs/mira/pull/275",
      checks: "passing",
      reviewDecision: null,
    },
    agents: [
      {
        agentId: "builder-204",
        serverId: "srv_m5",
        role: "worker",
        status: "running",
      },
    ],
  },
  {
    number: 210,
    title: "Stabilize staging shader cache",
    url: "https://github.com/terran-labs/mira/issues/210",
    stage: "queued",
    label: "ready",
    pr: null,
    agents: [],
  },
  {
    number: 211,
    title: "Add terrain LOD telemetry",
    url: "https://github.com/terran-labs/mira/issues/211",
    stage: "queued",
    label: "ready",
    pr: null,
    agents: [],
  },
];

const MACHINE_BADGES = new Map<number, string>([[204, "VortLab M5"]]);
const BOARD_CONTAINER_STYLE = { padding: 12 };

function LeanFloorHarness({
  onOpenAgent,
  onReprioritized,
}: {
  onOpenAgent: (agentId: string, serverId?: string) => void;
  onReprioritized: (issueNumber: number) => void;
}) {
  const [issues, setIssues] = useState<FactoryIssue[]>(INITIAL_ISSUES);
  const handleMoveToTop = useCallback(
    (issueNumber: number) => {
      onReprioritized(issueNumber);
      setIssues((current) => {
        const picked = current.find((item) => item.number === issueNumber);
        if (!picked) return current;
        return [picked, ...current.filter((item) => item.number !== issueNumber)];
      });
    },
    [onReprioritized],
  );
  const lanes = useMemo(() => factoryLanes(issues), [issues]);
  const context = useMemo<CardContext>(
    () => ({
      openAgent: onOpenAgent,
      machineBadges: MACHINE_BADGES,
      onMoveToTop: handleMoveToTop,
    }),
    [handleMoveToTop, onOpenAgent],
  );
  return (
    <div style={BOARD_CONTAINER_STYLE}>
      <FactoryBoard lanes={lanes} context={context} />
    </div>
  );
}

describe("Lean Factory Floor Board browser rendering", () => {
  it.each([
    { label: "desktop", width: 1280, height: 800 },
    { label: "mobile PWA", width: 390, height: 844 },
  ])(
    "renders kanban lanes, machine badges, clickable runner chips, and one-click reprioritization on $label",
    async ({ width, height }) => {
      await page.viewport(width, height);
      const openAgent = vi.fn();
      const reprioritized = vi.fn();

      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);

      try {
        act(() => {
          root.render(<LeanFloorHarness onOpenAgent={openAgent} onReprioritized={reprioritized} />);
        });

        // Allow ResizeObserver / onLayout width measurement in Chromium
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 60));
        });

        // Queued issues render in order (#210 then #211); clicking Top on #211 promotes it.
        const queuedTab = container.querySelector(
          '[data-testid="factory-lane-tab-queued"]',
        ) as HTMLElement | null;
        if (queuedTab) {
          act(() => queuedTab.click());
        }
        const promote211 = container.querySelector(
          '[data-testid="factory-issue-prioritize-211"]',
        ) as HTMLElement | null;
        expect(promote211).not.toBeNull();
        act(() => promote211!.click());
        expect(reprioritized).toHaveBeenCalledWith(211);

        const queuedLane = container.querySelector('[data-testid="factory-lane-queued"]');
        const orderedCards = Array.from(
          queuedLane?.querySelectorAll('[data-testid^="factory-issue-21"]') ?? [],
        ).map((el) => el.getAttribute("data-testid"));
        expect(orderedCards).toEqual(["factory-issue-211", "factory-issue-210"]);

        // Switch to Building lane on compact layout if tabbed, verify machine badge + clickable runner chip.
        const buildingTab = container.querySelector(
          '[data-testid="factory-lane-tab-building"]',
        ) as HTMLElement | null;
        if (buildingTab) {
          act(() => buildingTab.click());
        }
        const machineBadge = container.querySelector('[data-testid="factory-issue-machine-204"]');
        expect(machineBadge?.textContent).toContain("VortLab M5");

        const runnerButton = container.querySelector(
          '[data-testid="factory-issue-204"] [role="button"]',
        ) as HTMLElement | null;
        expect(runnerButton).not.toBeNull();
        act(() => runnerButton!.click());
        expect(openAgent).toHaveBeenCalledWith("builder-204", "srv_m5");
      } finally {
        act(() => root.unmount());
      }
    },
  );
});
