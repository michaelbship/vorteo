import { readFile } from "node:fs/promises";
import type {
  DashboardNewsletterCampaign,
  DashboardNewsletterGrowthDay,
} from "@getpaseo/protocol/messages";
import pLimit from "p-limit";
import { z } from "zod";

type CampaignStats = DashboardNewsletterCampaign["stats"];
export type NewsletterCampaignSummary = Omit<DashboardNewsletterCampaign, "stats" | "observedAt">;

export interface NewsletterSubscriber {
  /** Provider-local identity for in-process reconciliation only. */
  id: string;
  eligible: boolean;
  createdAt?: string;
  attributes: Record<string, unknown>;
}

export interface NewsletterProvider {
  readonly id: string;
  listCampaigns(): Promise<NewsletterCampaignSummary[]>;
  getCampaignStats(campaignId: string): Promise<CampaignStats>;
  listSubscribers(listId: string): AsyncIterable<NewsletterSubscriber>;
  getSubscriberGrowth(listId: string): Promise<DashboardNewsletterGrowthDay[]>;
}

const CAMPAIGN_PAGE_SIZE = 50;
const CONTACT_PAGE_SIZE = 500;
// Brevo's list endpoint reports only the last six months of events. Use a conservative cutoff.
const LIST_STATS_AGE_MS = 180 * 86_400_000;
const count = z.number().int().nonnegative();
const brevoId = count.positive();
const dateTime = z.iso.datetime({ offset: true });
const campaignStatus = z.enum([
  "draft",
  "sent",
  "archive",
  "queued",
  "suspended",
  "in_process",
  "in_review",
  "inProcess",
  "inReview",
  "cancelling",
  "cancelled",
]);
const stats = z.object({ globalStats: z.record(z.string(), z.unknown()).nullish() }).nullish();
const campaign = z.object({
  id: brevoId,
  name: z.string().min(1),
  status: campaignStatus,
  type: z.enum(["classic", "trigger"]).optional(),
  sentDate: z.string().nullish(),
  statistics: stats,
});
const campaignPage = z.object({
  campaigns: z.array(campaign).max(CAMPAIGN_PAGE_SIZE).optional(),
  count: count.optional(),
});
const campaignDetail = z.object({ id: brevoId, statistics: stats });
const contactPage = z.object({
  count,
  contacts: z
    .array(
      z.object({
        id: brevoId,
        email: z.string().nullish(),
        emailBlacklisted: z.boolean(),
        listUnsubscribed: z.array(brevoId).nullish(),
        createdAt: z.string().nullish(),
        attributes: z
          .object({
            INTERESTS: z.unknown().optional(),
            SOURCES: z.unknown().optional(),
          })
          .nullish(),
      }),
    )
    .max(CONTACT_PAGE_SIZE),
});
const statsFields = {
  sent: "sent",
  delivered: "delivered",
  hardBounces: "hardBounces",
  softBounces: "softBounces",
  totalClicks: "clickers",
  uniqueClicks: "uniqueClicks",
  unsubscribes: "unsubscriptions",
  complaints: "complaints",
  uniqueOpens: "uniqueViews",
} as const;

function normalizeTime(value: string | null | undefined): string | undefined {
  const parsed = dateTime.safeParse(value);
  if (!parsed.success) return undefined;
  return new Date(parsed.data).toISOString();
}

function readId(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) throw new Error("Invalid Brevo resource ID.");
  return brevoId.parse(Number(value));
}

function readStats(raw: z.infer<typeof stats>): CampaignStats {
  const global = raw?.globalStats;
  const values: CampaignStats = {};
  if (!global) return values;
  for (const key of Object.keys(statsFields) as Array<keyof typeof statsFields>) {
    const value = count.safeParse(global[statsFields[key]]);
    if (value.success) values[key] = value.data;
  }
  return values;
}

function normalizeCampaign(
  row: z.infer<typeof campaign>,
  metadata: { now: Date; provider: string },
) {
  const { now, provider } = metadata;
  const sentAt = normalizeTime(row.sentDate);
  let status: string = row.status;
  if (status === "inProcess") status = "in_process";
  if (status === "inReview") status = "in_review";
  const summary: NewsletterCampaignSummary = {
    provider,
    id: String(row.id),
    name: row.name,
    status,
    ...(sentAt ? { sentAt } : {}),
  };
  const age = sentAt ? now.getTime() - Date.parse(sentAt) : Infinity;
  const recentClassic = row.type === "classic" && age >= 0 && age < LIST_STATS_AGE_MS;
  const useListStats = (recentClassic && row.statistics?.globalStats) || status === "draft";
  return { summary, listValue: useListStats ? readStats(row.statistics) : undefined };
}

interface BrevoNewsletterOptions {
  apiKeyFile: string;
  signal: AbortSignal;
  providerId?: string;
  now?: Date;
  fetchReport?: typeof fetch;
}

export function createBrevoNewsletterProvider({
  apiKeyFile,
  signal,
  providerId = "brevo",
  now = new Date(),
  fetchReport = fetch,
}: BrevoNewsletterOptions): NewsletterProvider {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  const limit = pLimit(4);
  let credential: Promise<string> | undefined;
  let listStats = new Map<string, CampaignStats>();
  const detailStats = new Map<string, Promise<CampaignStats>>();

  async function get<T>(endpoint: string, query: Record<string, string>, schema: z.ZodType<T>) {
    return limit(async () => {
      deadline.throwIfAborted();
      credential ??= readFile(apiKeyFile, { encoding: "utf8", signal: deadline });
      try {
        const key = (await credential).trim();
        if (!key) throw new Error("Empty credential");
        const url = new URL("https://api.brevo.com/v3/" + endpoint);
        url.search = new URLSearchParams(query).toString();
        const response = await fetchReport(url, {
          method: "GET",
          headers: { "api-key": key },
          signal: AbortSignal.any([deadline, AbortSignal.timeout(10_000)]),
          redirect: "error",
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error("Unsuccessful response");
        }
        const payload: unknown = await response.json();
        deadline.throwIfAborted();
        return schema.parse(payload);
      } catch {
        deadline.throwIfAborted();
        throw new Error("Brevo newsletter data could not be read.");
      }
    });
  }

  async function discoverCampaigns(status?: "archive") {
    const found = new Map<string, ReturnType<typeof normalizeCampaign>>();
    let expected: number | undefined;
    while (true) {
      const payload = await get(
        "emailCampaigns",
        {
          statistics: "globalStats",
          excludeHtmlContent: "true",
          ...(status ? { status } : {}),
          sort: "asc",
          limit: String(CAMPAIGN_PAGE_SIZE),
          offset: String(found.size),
        },
        campaignPage,
      );
      const rows = payload.campaigns ?? [];
      if (!payload.campaigns && payload.count !== 0)
        throw new Error("Brevo campaign list was incomplete.");
      expected ??= payload.count;
      if (payload.count !== undefined && payload.count !== expected)
        throw new Error("Brevo campaign list changed during collection.");
      for (const row of rows) {
        const normalized = normalizeCampaign(row, { now, provider: providerId });
        if (found.has(normalized.summary.id)) throw new Error("Brevo campaign pages overlapped.");
        found.set(normalized.summary.id, normalized);
      }
      if (
        expected !== undefined &&
        (found.size > expected || (!rows.length && found.size < expected))
      )
        throw new Error("Brevo campaign list was incomplete.");
      if (found.size === expected || (expected === undefined && rows.length < CAMPAIGN_PAGE_SIZE))
        return found;
    }
  }

  async function listCampaigns() {
    listStats.clear();
    // Brevo documents an archive filter but does not promise archived rows in the default view.
    const [all, archived] = await Promise.all([discoverCampaigns(), discoverCampaigns("archive")]);
    for (const [id, row] of archived) {
      const previouslyDiscovered = all.get(id);
      const sentAt = row.summary.sentAt ?? previouslyDiscovered?.summary.sentAt;
      if (sentAt) row.summary.sentAt = sentAt;
      row.listValue ??= previouslyDiscovered?.listValue;
      all.set(id, row);
    }
    const summaries: NewsletterCampaignSummary[] = [];
    const available = new Map<string, CampaignStats>();
    for (const [id, { summary, listValue }] of all) {
      summaries.push(summary);
      if (listValue) available.set(id, listValue);
    }
    listStats = available;
    return summaries;
  }

  async function getCampaignStats(campaignId: string): Promise<CampaignStats> {
    deadline.throwIfAborted();
    const id = readId(campaignId);
    const listValue = listStats.get(campaignId);
    if (listValue) return listValue;
    const pending = detailStats.get(campaignId);
    if (pending) return pending;
    const detail = get(
      `emailCampaigns/${campaignId}`,
      {
        statistics: "globalStats",
        excludeHtmlContent: "true",
      },
      campaignDetail,
    ).then((report) => {
      if (report.id !== id) throw new Error("Brevo returned a different campaign.");
      return readStats(report.statistics);
    });
    detailStats.set(campaignId, detail);
    return detail;
  }

  async function* listSubscribers(listId: string): AsyncIterable<NewsletterSubscriber> {
    const id = readId(listId);
    const seen = new Set<number>();
    let expected: number | undefined;
    while (true) {
      const payload = await get(
        `contacts/lists/${listId}/contacts`,
        {
          sort: "asc",
          limit: String(CONTACT_PAGE_SIZE),
          offset: String(seen.size),
        },
        contactPage,
      );
      expected ??= payload.count;
      if (payload.count !== expected || seen.size + payload.contacts.length > expected)
        throw new Error("Brevo contact list changed during collection.");
      for (const row of payload.contacts) {
        deadline.throwIfAborted();
        if (seen.has(row.id)) throw new Error("Brevo contact pages overlapped.");
        seen.add(row.id);
        const eligible =
          Boolean(row.email?.trim()) &&
          !row.emailBlacklisted &&
          !row.listUnsubscribed?.includes(id);
        yield {
          id: String(row.id),
          eligible,
          createdAt: normalizeTime(row.createdAt),
          attributes: row.attributes ?? {},
        };
      }
      if (seen.size === expected) return;
      if (!payload.contacts.length) throw new Error("Brevo contact list was incomplete.");
    }
  }

  return {
    id: providerId,
    listCampaigns,
    getCampaignStats,
    listSubscribers,
    async getSubscriberGrowth(listId) {
      deadline.throwIfAborted();
      readId(listId);
      // Contact creation time and present-day membership do not establish historical list signups.
      return [];
    },
  };
}

export const createNewsletterProvider = createBrevoNewsletterProvider;
