import type {
  DashboardNewsletter,
  DashboardNewsletterCampaign,
  DashboardSample,
} from "@getpaseo/protocol/messages";
import { expect, test } from "vitest";
import {
  defaultNewsletterCampaignKey,
  isNewsletterCampaignSent,
  newsletterCampaignKey,
  newsletterCampaigns,
  newsletterClickRate,
  newsletterGrowthWindow,
  newsletterObservationLabel,
  newsletterReportsThrough,
  newsletterStat,
  selectNewsletterSource,
  visibleNewsletterCampaigns,
} from "./newsletter";

const observedAt = "2026-12-01T20:00:00.000Z";

function campaign(
  id: string,
  stats: DashboardNewsletterCampaign["stats"],
  status = "sent",
): DashboardNewsletterCampaign {
  return { provider: "brevo", id, name: id, status, stats, observedAt };
}

test("sent totals use observed values and weight click rate by reported deliveries", () => {
  const campaigns = newsletterCampaigns({
    campaigns: [
      campaign("launch", { delivered: 100, uniqueClicks: 5 }),
      campaign("updates", { delivered: 10, uniqueClicks: 0 }),
      campaign("unpaired", { delivered: 50 }),
      campaign("draft", {}, "draft"),
    ],
    growth: [],
  }).filter(isNewsletterCampaignSent);
  expect(newsletterStat(campaigns, "delivered")).toEqual({ value: 160, observed: 3 });
  expect(newsletterStat(campaigns, "uniqueOpens")).toEqual({ value: undefined, observed: 0 });
  expect(newsletterClickRate(campaigns)).toEqual({ value: 5 / 110, observed: 2 });
  expect(
    newsletterClickRate([campaign("none", { delivered: 0, uniqueClicks: 0 })]).value,
  ).toBeUndefined();
});

test("configured drafts remain selectable without entering the sent totals", () => {
  const configured = { provider: "brevo", id: "selected" };
  const portfolio = {
    campaigns: [
      campaign("sent", {}),
      campaign("hidden", {}, "draft"),
      campaign("selected", {}, "draft"),
    ],
    defaultCampaign: configured,
    growth: [],
  };
  const campaigns = newsletterCampaigns(portfolio);
  const selected = defaultNewsletterCampaignKey(portfolio, campaigns);
  expect(selected).toBe(newsletterCampaignKey(configured));
  expect(visibleNewsletterCampaigns(campaigns, selected, false).map(({ id }) => id)).toEqual([
    "selected",
    "sent",
  ]);
  expect(visibleNewsletterCampaigns(campaigns, selected, true)).toHaveLength(3);
  expect(
    defaultNewsletterCampaignKey(
      { ...portfolio, defaultCampaign: { ...configured, id: "missing" } },
      campaigns,
    ),
  ).toBe(newsletterCampaignKey({ ...configured, id: "missing" }));
});

test("chooses the authorized Host portfolio once and ignores older samples with a removed portfolio", () => {
  function snapshot(at: string, newsletter?: DashboardNewsletter): DashboardSample {
    return { at, values: {}, unavailable: [], newsletter };
  }
  const portfolio = { campaigns: [campaign("shared", { delivered: 25 })], growth: [] };
  const host = {
    serverId: "host",
    label: "Host",
    online: false,
    samples: [snapshot(observedAt, portfolio)],
  };
  const dev = {
    serverId: "dev",
    label: "Dev",
    online: true,
    samples: [snapshot("2026-12-01T21:00:00.000Z", portfolio)],
  };
  expect(selectNewsletterSource([dev, host], "host")?.serverId).toBe("host");
  const removed = { ...host, samples: [...host.samples, snapshot("2026-12-01T22:00:00.000Z")] };
  expect(selectNewsletterSource([dev, removed], "host")?.serverId).toBe("dev");
  expect(selectNewsletterSource([{ ...host, samples: [] }], "host")).toBeNull();
});

test("daily growth retains gaps and keeps verified growth separate from first observations", () => {
  const growth = newsletterGrowthWindow(
    {
      campaigns: [],
      audience: {
        provider: "brevo",
        listId: "one",
        observedAt,
        eligible: 30,
        interests: {},
        sources: {},
      },
      growth: [
        { provider: "brevo", listId: "one", day: "2026-11-29", eligible: 20 },
        { provider: "brevo", listId: "two", day: "2026-11-30", eligible: 45 },
        {
          provider: "brevo",
          listId: "one",
          day: "2026-12-01",
          eligible: 30,
          firstObservedAdditions: 0,
        },
      ],
    },
    Date.parse(observedAt),
    3,
  );
  expect(growth.map(({ point }) => point?.eligible)).toEqual([20, undefined, 30]);
  expect(growth[2]?.point?.firstObservedAdditions).toBe(0);
  expect(growth[2]?.point?.newSubscribers).toBeUndefined();
});

test("a recent sample cannot make a retained campaign report appear fresh", () => {
  const now = Date.parse("2026-12-01T23:00:00.000Z");
  const recent = new Date(now).toISOString();
  const report = campaign("retained", { delivered: 65 });
  const portfolio = { observedAt: recent, campaigns: [report], growth: [] };
  const source = selectNewsletterSource(
    [
      {
        serverId: "host",
        label: "Host",
        online: true,
        samples: [{ at: recent, values: {}, unavailable: [], newsletter: portfolio }],
      },
    ],
    "host",
  );
  expect(source?.observedAt).toBe(recent);
  const reportTimestamp = newsletterReportsThrough(source?.portfolio.campaigns ?? []);
  expect(reportTimestamp).toBe(observedAt);
  expect(newsletterObservationLabel(reportTimestamp!, true, now)).toMatch(/^Last available/);
});

test("archiving an issue keeps send evidence while retained stats leave current coverage", () => {
  const sent = campaign("published", { sent: 120, delivered: 100, uniqueClicks: 5 });
  const archived = { ...sent, status: "archive" };
  const suspended = { ...campaign("paused", { delivered: 10, uniqueClicks: 0 }, "suspended") };
  const inProgress = { ...campaign("processing", {}, "in_process"), sentAt: observedAt };
  const retained = { ...archived, statsUnavailable: true };
  expect(isNewsletterCampaignSent(archived)).toBe(true);
  expect(isNewsletterCampaignSent(suspended)).toBe(true);
  expect(isNewsletterCampaignSent(inProgress)).toBe(true);
  expect(isNewsletterCampaignSent(campaign("untouched", {}, "draft"))).toBe(false);
  expect(newsletterStat([archived, suspended], "delivered")).toEqual(
    newsletterStat([sent, suspended], "delivered"),
  );
  expect(newsletterStat([retained, suspended], "delivered")).toEqual({ value: 10, observed: 1 });
  expect(newsletterClickRate([retained, suspended])).toEqual({ value: 0, observed: 1 });
  expect(newsletterStat([retained], "delivered", true)).toEqual({ value: 100, observed: 1 });
  expect(newsletterReportsThrough([retained])).toBeUndefined();
});
