import { expect, test } from "vitest";
import type { DashboardSample } from "@getpaseo/protocol/messages";
import { getDashboardWindow } from "./history";
import { campaignStatus, combineDashboardSources, dashboardPointContributors } from "./combined";

test("keeps gaps between hours and UTC days, including a metric missing from the final observation", () => {
  const earlier = { at: "2026-11-23T22:00:00.000Z", values: { active: 4 }, unavailable: [] };
  const midday = { at: "2026-11-25T12:00:00.000Z", values: { active: 0 }, unavailable: [] };
  const latest = { at: "2026-11-25T14:00:00.000Z", values: {}, unavailable: ["Source offline"] };
  const samples = [latest, earlier, midday];

  const hourly = getDashboardWindow(samples, 1);
  expect(hourly.points.slice(-3).map(({ sample }) => sample)).toEqual([midday, undefined, latest]);
  expect(hourly.keys).toEqual(["active"]);

  const daily = getDashboardWindow(samples, 7);
  expect(daily.points.slice(-3).map(({ sample }) => sample)).toEqual([earlier, undefined, latest]);
  expect(daily.latest).toEqual(latest);
  expect(daily.keys).toEqual(["active"]);
});

test("combines only matching hours and keeps repository and account-scoped metrics out of totals", () => {
  function sample(at: string, values: DashboardSample["values"]): DashboardSample {
    return { at, values, unavailable: [] };
  }
  const combined = combineDashboardSources([
    {
      serverId: "host",
      samples: [
        sample("2026-12-01T12:13:00.000Z", { workspaces: 9 }),
        sample("2026-12-01T12:52:00.000Z", {
          workspaces: 2,
          intervalTokens: 0,
          projects: 2,
          "releases:Org/Repo": 44,
          "newsletterCampaignStatus:42:sent": 1,
        }),
        sample("2026-12-01T14:14:00.000Z", { workspaces: 4, "releases:Org/Repo": 45 }),
      ],
    },
    {
      serverId: "dev",
      samples: [
        sample("2026-12-01T12:08:00.000Z", {
          workspaces: 3,
          projects: 2,
          "releases:org/repo": 81,
          "newsletterCampaignStatus:42:draft": 1,
        }),
      ],
    },
    { serverId: "unsupported", samples: [] },
  ]);
  const window = getDashboardWindow(combined.samples, 1);
  expect(window.points.slice(-3).map((point) => point.sample?.values)).toEqual([
    { workspaces: 5, intervalTokens: 0, projectRegistrations: 4 },
    undefined,
    { workspaces: 4 },
  ]);
  expect([...combined.coverage.byHour.values()]).toEqual([
    { workspaces: 2, intervalTokens: 1, projectRegistrations: 2 },
    { workspaces: 1 },
  ]);
  const [observed, gap] = window.points.slice(-3);
  expect(dashboardPointContributors(combined.coverage, "workspaces", observed!, false)).toBe(2);
  expect(dashboardPointContributors(combined.coverage, "workspaces", gap!, false)).toBe(0);
  const lastDay = getDashboardWindow(combined.samples, 7).points.at(-1)!;
  expect(dashboardPointContributors(combined.coverage, "workspaces", lastDay, false)).toBe(1);
  expect(dashboardPointContributors(combined.coverage, "intervalTokens", lastDay, true)).toBe(1);
  expect(combined.latestObservedAt).toBe("2026-12-01T14:14:00.000Z");
  expect(combined.sharedByServer.get("host")).toEqual(
    new Set(["campaign:42", "releases:org/repo"]),
  );
  expect(combined.sharedByServer.get("dev")).toEqual(new Set(["campaign:42"]));
  expect(campaignStatus("newsletterCampaignStatus:42:draft")).toEqual({
    id: "42",
    status: "draft",
  });
});

test("sums observed interval changes per UTC day and counts reported hours including zero", () => {
  const samples: DashboardSample[] = [
    { at: "2026-11-24T23:55:00.000Z", values: { intervalTokens: 2 }, unavailable: [] },
    { at: "2026-11-25T00:10:00.000Z", values: { intervalTokens: 99 }, unavailable: [] },
    { at: "2026-11-25T00:20:00.000Z", values: { intervalTokens: 3 }, unavailable: [] },
    { at: "2026-11-25T02:00:00.000Z", values: { intervalTokens: 0 }, unavailable: [] },
    { at: "2026-11-25T03:00:00.000Z", values: {}, unavailable: [] },
  ];
  const { latest, points } = getDashboardWindow(samples, 7);
  const [missing, previous, current] = points.slice(-3);
  expect(missing?.intervals?.get("intervalTokens")).toBeUndefined();
  expect(previous?.intervals?.get("intervalTokens")).toEqual({ sum: 2, hours: 1 });
  expect(current?.intervals?.get("intervalTokens")).toEqual({ sum: 3, hours: 2 });
  expect(latest).toBe(samples.at(-1));
});
