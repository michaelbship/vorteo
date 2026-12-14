import type { DashboardNewsletter, DashboardNewsletterCampaign } from "@getpaseo/protocol/messages";
import { createNewsletterProvider } from "./dashboard-newsletter-provider.js";
import { createNewsletterAudienceCollector } from "./dashboard-newsletter-audience.js";
import { readNewsletterReport, saveNewsletterReport } from "./dashboard-newsletter-store.js";

interface AudienceSettings {
  listId: number;
  apiKeyFile: string;
  sourceNames?: string[];
  providerId?: string;
}
interface CampaignSettings {
  campaignId?: number;
  apiKeyFile: string;
  providerId?: string;
}
type AudienceCollector = ReturnType<typeof createNewsletterAudienceCollector>;

// Older apps read numeric series from the selected issue. Discovery still covers every issue.
function addLegacyCampaignValues(
  values: Record<string, number>,
  campaign: DashboardNewsletterCampaign,
) {
  const fields = {
    sent: "Sent",
    delivered: "Delivered",
    hardBounces: "HardBounces",
    softBounces: "SoftBounces",
    totalClicks: "Clickers",
    uniqueClicks: "UniqueClicks",
    unsubscribes: "Unsubscribes",
    complaints: "Complaints",
    uniqueOpens: "UniqueOpens",
  } as const;
  values[`newsletterCampaignStatus:${campaign.id}:${campaign.status}`] = 1;
  for (const field of Object.keys(fields) as (keyof typeof fields)[]) {
    const count = campaign.stats[field];
    if (count !== undefined) values[`newsletterCampaign${fields[field]}:${campaign.id}`] = count;
  }
}

export async function collectNewsletterReport(
  home: string,
  now: Date,
  audienceSettings: AudienceSettings | undefined,
  campaignSettings: CampaignSettings | undefined,
  signal: AbortSignal,
  values: Record<string, number>,
  unavailable: string[],
  audienceCollector: AudienceCollector,
) {
  const apiKeyFile = campaignSettings?.apiKeyFile ?? audienceSettings?.apiKeyFile;
  if (!apiKeyFile) return;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
  const providerId = campaignSettings?.providerId ?? audienceSettings?.providerId;
  const campaigns = createNewsletterProvider({ apiKeyFile, signal: deadline, now, providerId });
  const report: DashboardNewsletter = { campaigns: [], growth: [] };
  const failedReports = new Set<string>();
  if (campaignSettings?.campaignId !== undefined) {
    report.defaultCampaign = { provider: campaigns.id, id: String(campaignSettings.campaignId) };
  }

  async function collectCampaigns() {
    try {
      const issues = await campaigns.listCampaigns();
      report.observedAt = now.toISOString();
      // Prioritize campaigns without a report, then refresh the oldest retained observations.
      // Rotate ties so the same old archive cannot consume every request deadline.
      const previous = await readNewsletterReport(home);
      const times = new Map(
        previous?.campaigns
          .filter((row) => row.provider === campaigns.id && Object.keys(row.stats).length > 0)
          .map((row) => [row.id, Date.parse(row.observedAt)]),
      );
      const offset = issues.length ? Math.floor(now.valueOf() / 3_600_000) % issues.length : 0;
      const ordered = [...issues.slice(offset), ...issues.slice(0, offset)].sort(
        (a, b) => (times.get(a.id) ?? 0) - (times.get(b.id) ?? 0),
      );
      async function readIssue(issue: (typeof issues)[number]) {
        let stats: DashboardNewsletterCampaign["stats"];
        try {
          stats = await campaigns.getCampaignStats(issue.id);
          if (!["draft", "queued"].includes(issue.status) && !Object.keys(stats).length) {
            failedReports.add(JSON.stringify([issue.provider, issue.id]));
          }
        } catch {
          failedReports.add(JSON.stringify([issue.provider, issue.id]));
          stats = {};
        }
        const observation = { ...issue, stats, observedAt: now.toISOString() };
        if (issue.id === report.defaultCampaign?.id) addLegacyCampaignValues(values, observation);
        return observation;
      }
      for (let index = 0; index < ordered.length; index += 4) {
        signal.throwIfAborted();
        report.campaigns.push(
          ...(await Promise.all(ordered.slice(index, index + 4).map(readIssue))),
        );
      }
      if (failedReports.size)
        unavailable.push(
          "Newsletter statistics unavailable for " + failedReports.size + " campaigns.",
        );
    } catch {
      unavailable.push("Newsletter campaign discovery or refresh incomplete.");
      delete report.observedAt;
    }
  }
  async function collectAudience() {
    if (!audienceSettings) return;
    try {
      const audienceProviderId = audienceSettings.providerId ?? providerId;
      const provider =
        audienceSettings.apiKeyFile === apiKeyFile && audienceProviderId === providerId
          ? campaigns
          : createNewsletterProvider({
              apiKeyFile: audienceSettings.apiKeyFile,
              signal: deadline,
              now,
              providerId: audienceProviderId,
            });
      const { audience, growth } = await audienceCollector.collect({
        provider,
        now,
        signal: deadline,
        listId: String(audienceSettings.listId),
        interestNames: ["mira", "freed", "vorteo", "vorton"],
        sourceNames: [
          ...new Set([
            "terranlabs.com",
            "marsxplr.com",
            "syn3h.com",
            ...(audienceSettings.sourceNames ?? []),
          ]),
        ],
      });
      report.audience = audience;
      report.growth = growth;
      try {
        report.growth.push(
          ...(await provider.getSubscriberGrowth(String(audienceSettings.listId))),
        );
      } catch {
        unavailable.push("Newsletter signup history unavailable.");
      }
      values.newsletterEligible = audience.eligible;
      for (const [source, count] of Object.entries(audience.sources)) {
        values["newsletterSource:" + source] = count;
      }
    } catch {
      unavailable.push("Newsletter unavailable at this observation.");
    }
  }
  await Promise.all([collectCampaigns(), collectAudience()]);
  signal.throwIfAborted();
  if (!report.observedAt && !report.audience && !report.campaigns.length) return;
  await saveNewsletterReport(home, report, signal, failedReports);
}
