import { expect, test } from "vitest";
import type { DashboardSample } from "@getpaseo/protocol/messages";
import { dashboardCost, dashboardRangeDays, groupDashboardMetrics } from "./projects";
import { dashboardSourcesState } from "./attention-model";
import {
  dashboardScope,
  effectiveDashboardScopeSelection,
  scopedDashboardHistoryKey,
  UNSCOPED_DASHBOARD,
} from "./scope";

function observation(at: string, values: DashboardSample["values"]): DashboardSample {
  return { at, values, unavailable: [] };
}

test("scope cache stays isolated by host, authorization, kind, ID and time range", () => {
  const host = { serverId: "host", authorizationGeneration: 1, connectionEpoch: 2 };
  const workspace = dashboardScope("same", null);
  const thread = dashboardScope("same", "same");
  expect(dashboardScope(null, null)).toBeNull();
  expect(scopedDashboardHistoryKey(host, thread, 168)).toEqual([
    "dashboard-history",
    "host",
    1,
    2,
    "scope",
    "thread",
    "same",
    168,
  ]);
  expect(scopedDashboardHistoryKey(host, workspace, 168)).not.toEqual(
    scopedDashboardHistoryKey(host, thread, 168),
  );
  expect(scopedDashboardHistoryKey({ ...host, serverId: "dev" }, workspace, 168)).not.toEqual(
    scopedDashboardHistoryKey(host, workspace, 168),
  );
});

test("detached workspace and thread selections never reach the online scope key", () => {
  const selection = { workspaceId: "alpha", thread: { id: "thread-1", workspaceId: "alpha" } };
  const workspaces = new Map([
    ["alpha", { archivingAt: null }],
    ["beta", { archivingAt: null }],
  ]);
  const ready = { workspaces, hasHydratedWorkspaces: true, hasHydratedAgents: true };
  const original = { ...ready, agents: new Map([["thread-1", { workspaceId: "alpha" }]]) };
  expect(effectiveDashboardScopeSelection(selection, original, true)).toBe(selection);
  expect(effectiveDashboardScopeSelection(selection, undefined, false)).toBe(selection);
  expect(effectiveDashboardScopeSelection(selection, undefined, true)).toBe(UNSCOPED_DASHBOARD);

  const moved = { ...ready, agents: new Map([["thread-1", { workspaceId: "beta" }]]) };
  const archived = {
    ...ready,
    agents: new Map([["thread-1", { workspaceId: "alpha", archivedAt: new Date(0) }]]),
  };
  for (const changed of [moved, archived, { ...ready, agents: new Map() }]) {
    expect(effectiveDashboardScopeSelection(selection, changed, true)).toEqual({
      workspaceId: "alpha",
      thread: null,
    });
  }
  const deleted = { ...original, workspaces: new Map() };
  expect(effectiveDashboardScopeSelection(selection, deleted, true)).toBe(UNSCOPED_DASHBOARD);
  const archiving = { ...original, workspaces: new Map([["alpha", { archivingAt: "now" }]]) };
  expect(effectiveDashboardScopeSelection(selection, archiving, true)).toBe(UNSCOPED_DASHBOARD);
});

test("metrics group by project with the agreed primary metric first", () => {
  const keys = [
    "open:terran-labs/vorteo",
    "workspaces",
    "apiUsd",
    "synSessions",
    "synPlayers",
    "miraCampaignJoins:launch",
    "releases:terran-labs/syn3h",
    "newsletterCampaignDelivered:42",
    "newsletterEligible",
    "newsletterSource:website",
    "factory-queued:Org/Freed",
    "releases:Org/Freed",
    "open:org/freed",
    "releases:Other/freed",
    "unknownKey",
  ];
  expect(groupDashboardMetrics(keys)).toEqual([
    {
      id: "Mira",
      name: "Mira",
      primary: "synPlayers",
      keys: ["synPlayers", "synSessions", "miraCampaignJoins:launch", "releases:terran-labs/syn3h"],
    },
    {
      id: "org/freed",
      name: "org/freed",
      primary: "releases:Org/Freed",
      keys: ["releases:Org/Freed", "factory-queued:Org/Freed", "open:org/freed"],
    },
    { id: "Other metrics", name: "Other metrics", primary: "unknownKey", keys: ["unknownKey"] },
    {
      id: "other/freed",
      name: "other/freed",
      primary: "releases:Other/freed",
      keys: ["releases:Other/freed"],
    },
    {
      id: "Terran Almanac",
      name: "Terran Almanac",
      primary: "newsletterEligible",
      keys: ["newsletterEligible", "newsletterCampaignDelivered:42", "newsletterSource:website"],
    },
    {
      id: "Vorteo System",
      name: "Vorteo System",
      primary: "workspaces",
      keys: ["workspaces", "open:terran-labs/vorteo", "apiUsd"],
    },
  ]);
  expect(groupDashboardMetrics([], ["Terran Almanac"])).toEqual([
    { id: "Terran Almanac", name: "Terran Almanac", primary: undefined, keys: [] },
  ]);
});

test("a range sums hourly cost while All shows the lifetime thread total", () => {
  const now = Date.parse("2026-12-02T12:30:00.000Z");
  const samples = [
    observation("2026-11-20T12:05:00.000Z", { apiUsd: 50, intervalApiUsd: 9 }),
    observation("2026-12-02T09:05:00.000Z", { apiUsd: 90, intervalApiUsd: 2 }),
    observation("2026-12-02T09:40:00.000Z", { apiUsd: 95, intervalApiUsd: 3 }),
    observation("2026-12-02T12:05:00.000Z", { apiUsd: 100, intervalApiUsd: 1 }),
  ];
  const cases = [
    { range: "1", value: 4 },
    { range: "30", value: 13 },
    { range: "all", value: 100 },
  ] as const;
  for (const { range, value } of cases) {
    expect(dashboardCost(samples, range, now).value).toBe(value);
  }
  // Two combined environments: missing environment-hours are disclosed, never filled in.
  const coverage = {
    total: 2,
    byHour: new Map([[Date.parse("2026-12-02T12:00:00.000Z"), { intervalApiUsd: 1, apiUsd: 2 }]]),
  };
  const combined = [observation("2026-12-02T12:00:00.000Z", { apiUsd: 7, intervalApiUsd: 1 })];
  expect(dashboardCost(combined, "1", now, coverage)).toMatchObject({ observed: 1, expected: 48 });
  expect(dashboardCost(combined, "all", now, coverage)).toMatchObject({ value: 7, observed: 2 });
  // All spans UTC calendar days, as the chart buckets do, so the first sample stays in view.
  const boundary = [
    observation("2026-01-01T23:50:00.000Z", {}),
    observation("2026-01-03T00:10:00.000Z", {}),
  ];
  expect(dashboardRangeDays("all", boundary)).toBe(3);
  expect(dashboardRangeDays("all", boundary.slice(0, 1))).toBe(1);
  expect(
    dashboardCost([observation("2026-12-02T12:05:00.000Z", { apiUsd: 1 })], "7", now).value,
  ).toBeUndefined();
});

// An owner who set up no optional source can open an explanation of what sources are. Only a
// daemon that reports which sources its settings name can say that none are; others, and any
// environment still unknown, keep the plain summary, and problems always come first.
test.each([
  ["one environment naming none", [{ issues: 0, namedSources: [] }], true],
  ["one environment naming a source", [{ issues: 0, namedSources: ["newsletter"] }], false],
  ["a daemon that does not report it", [{ issues: 0 }], false],
  ["one environment unknown", [{ issues: 0, namedSources: [] }, { issues: 0 }], false],
  [
    "both naming none",
    [
      { issues: 0, namedSources: [] },
      { issues: 0, namedSources: [] },
    ],
    true,
  ],
  ["a source needing attention", [{ issues: 1, namedSources: [] }], false],
] as const)("the sources explanation is offered for %s", (_name, environments, offered) => {
  expect(dashboardSourcesState(environments).kind === "none-set-up").toBe(offered);
});
