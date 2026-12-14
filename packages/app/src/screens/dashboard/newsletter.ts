import type {
  DashboardNewsletter,
  DashboardNewsletterCampaign,
  DashboardNewsletterGrowthDay,
  DashboardSample,
} from "@getpaseo/protocol/messages";
import { DASHBOARD_HOUR_MS, getDashboardWindow } from "./history";

type CampaignIdentity = Pick<DashboardNewsletterCampaign, "provider" | "id">;
type StatName = keyof DashboardNewsletterCampaign["stats"];

export interface NewsletterEnvironment {
  serverId: string;
  label: string;
  samples: readonly DashboardSample[];
  online: boolean;
}

export interface NewsletterSource {
  serverId: string;
  label: string;
  portfolio: DashboardNewsletter;
  observedAt: string;
  online: boolean;
  issues: readonly string[];
}

export function getNewsletterSource(environment: NewsletterEnvironment): NewsletterSource | null {
  const latest = getDashboardWindow(environment.samples, 1).latest;
  const portfolio = latest?.newsletter;
  if (!portfolio) return null;
  return {
    serverId: environment.serverId,
    label: environment.label,
    portfolio,
    observedAt:
      portfolio.observedAt ??
      [
        ...portfolio.campaigns.map((campaign) => campaign.observedAt),
        portfolio.audience?.observedAt,
      ]
        .filter((at) => at !== undefined)
        .sort((left, right) => Date.parse(right) - Date.parse(left))[0] ??
      latest.at,
    online: environment.online,
    issues: latest.unavailable.filter((issue) => /newsletter|brevo/i.test(issue)),
  };
}

export function newsletterReportsThrough(campaigns: readonly DashboardNewsletterCampaign[]) {
  return campaigns
    .filter((campaign) => !campaign.statsUnavailable)
    .map(({ observedAt }) => observedAt)
    .sort((left, right) => Date.parse(left) - Date.parse(right))[0];
}

export function newsletterObservationLabel(at: string, online: boolean, now: number) {
  const stale = now - Date.parse(at) >= 2 * DASHBOARD_HOUR_MS;
  const label = online && !stale ? "Observed" : "Last available";
  return label + " · " + new Date(at).toLocaleString();
}

export function selectNewsletterSource(
  environments: readonly NewsletterEnvironment[],
  hostServerId: string | null,
): NewsletterSource | null {
  const sources = environments.map(getNewsletterSource).filter((source) => source !== null);
  const host = sources.find(({ serverId }) => serverId === hostServerId);
  if (host) return host;
  return (
    sources.sort(
      (left, right) =>
        Date.parse(right.observedAt) - Date.parse(left.observedAt) ||
        left.serverId.localeCompare(right.serverId),
    )[0] ?? null
  );
}

export function newsletterCampaignKey({ provider, id }: CampaignIdentity) {
  return JSON.stringify([provider, id]);
}

export function newsletterCampaigns(portfolio: DashboardNewsletter) {
  const byIdentity = new Map<string, DashboardNewsletterCampaign>();
  for (const campaign of portfolio.campaigns) {
    const key = newsletterCampaignKey(campaign);
    const existing = byIdentity.get(key);
    if (!existing || Date.parse(campaign.observedAt) > Date.parse(existing.observedAt)) {
      byIdentity.set(key, campaign);
    }
  }
  return [...byIdentity.values()].sort(
    (left, right) =>
      Date.parse(right.sentAt ?? right.observedAt) - Date.parse(left.sentAt ?? left.observedAt) ||
      newsletterCampaignKey(left).localeCompare(newsletterCampaignKey(right)),
  );
}

export function isNewsletterCampaignSent(campaign: DashboardNewsletterCampaign): boolean {
  return (
    campaign.status.toLowerCase() === "sent" ||
    Boolean(campaign.sentAt) ||
    (campaign.stats.sent ?? 0) > 0 ||
    (campaign.stats.delivered ?? 0) > 0
  );
}

export function defaultNewsletterCampaignKey(
  portfolio: DashboardNewsletter,
  campaigns: readonly DashboardNewsletterCampaign[],
): string | null {
  if (portfolio.defaultCampaign) return newsletterCampaignKey(portfolio.defaultCampaign);
  const sent = campaigns.find(isNewsletterCampaignSent);
  return sent ? newsletterCampaignKey(sent) : null;
}

export function visibleNewsletterCampaigns(
  campaigns: readonly DashboardNewsletterCampaign[],
  selectedKey: string | null,
  includeUnsent: boolean,
) {
  if (includeUnsent) return campaigns;
  return campaigns.filter(
    (campaign) =>
      isNewsletterCampaignSent(campaign) || newsletterCampaignKey(campaign) === selectedKey,
  );
}

export function newsletterStat(
  campaigns: readonly DashboardNewsletterCampaign[],
  stat: StatName,
  includeRetained = false,
) {
  let value: number | undefined;
  let observed = 0;
  for (const campaign of campaigns) {
    if (campaign.statsUnavailable && !includeRetained) continue;
    const count = campaign.stats[stat];
    if (count === undefined) continue;
    value = (value ?? 0) + count;
    observed++;
  }
  return { value, observed };
}

export function newsletterClickRate(
  campaigns: readonly DashboardNewsletterCampaign[],
  includeRetained = false,
) {
  let clicks = 0;
  let delivered = 0;
  let observed = 0;
  for (const campaign of campaigns) {
    if (campaign.statsUnavailable && !includeRetained) continue;
    const stats = campaign.stats;
    if (!stats.delivered || stats.uniqueClicks === undefined) continue;
    clicks += stats.uniqueClicks;
    delivered += stats.delivered;
    observed++;
  }
  return { value: delivered > 0 ? clicks / delivered : undefined, observed };
}

export function formatNewsletterClickRate(value: number | undefined) {
  return (
    value?.toLocaleString(undefined, { style: "percent", maximumFractionDigits: 2 }) ??
    "Unavailable"
  );
}

const UTC_DAY_MS = 86_400_000;

export function newsletterGrowthWindow(portfolio: DashboardNewsletter, now: number, days: number) {
  const through = Math.floor(now / UTC_DAY_MS) * UTC_DAY_MS;
  const byDate = new Map<string, DashboardNewsletterGrowthDay>();
  const newest = [...portfolio.growth].sort((left, right) => right.day.localeCompare(left.day))[0];
  const list = portfolio.audience ?? newest;
  if (!list) return [];
  for (const point of portfolio.growth) {
    if (point.provider === list.provider && point.listId === list.listId)
      byDate.set(point.day, point);
  }
  return Array.from({ length: days }, (_, index) => {
    const day = new Date(through - (days - index - 1) * UTC_DAY_MS).toISOString().slice(0, 10);
    return { day, point: byDate.get(day) };
  });
}

export function isLegacyNewsletterMetric(id: string) {
  return id === "subscribers" || id.startsWith("newsletter") || id.startsWith("campaign:");
}
