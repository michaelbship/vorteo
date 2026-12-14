import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  DashboardNewsletterSchema,
  type DashboardNewsletter,
  type DashboardNewsletterCampaign,
  type DashboardNewsletterGrowthDay,
} from "@getpaseo/protocol/messages";
import { writeJsonFileAtomic } from "./atomic-file.js";

function reportPath(home: string) {
  return path.join(home, "dashboard", "newsletter", "report.json");
}

export async function readNewsletterReport(home: string): Promise<DashboardNewsletter | undefined> {
  try {
    return DashboardNewsletterSchema.parse(JSON.parse(await readFile(reportPath(home), "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

// IDs are local to a provider. Keep prior providers and archived issues after a migration.
export async function saveNewsletterReport(
  home: string,
  observation: DashboardNewsletter,
  signal: AbortSignal,
  failedReports: ReadonlySet<string> = new Set(),
): Promise<void> {
  const previous = await readNewsletterReport(home);
  const campaigns = new Map<string, DashboardNewsletterCampaign>();
  for (const item of previous?.campaigns ?? []) {
    campaigns.set(JSON.stringify([item.provider, item.id]), item);
  }
  for (const item of observation.campaigns) {
    const key = JSON.stringify([item.provider, item.id]);
    const last = campaigns.get(key);
    // Keep the prior result with its actual timestamp after a transient provider failure.
    campaigns.set(
      key,
      failedReports.has(key) ? { ...(last ?? item), statsUnavailable: true } : item,
    );
  }
  const growth = new Map<string, DashboardNewsletterGrowthDay>();
  for (const item of [...(previous?.growth ?? []), ...observation.growth]) {
    const key = JSON.stringify([item.provider, item.listId, item.day]);
    growth.set(key, { ...growth.get(key), ...item });
  }
  const next = DashboardNewsletterSchema.parse({
    observedAt: observation.observedAt ?? previous?.observedAt,
    defaultCampaign: observation.defaultCampaign,
    audience: observation.audience ?? previous?.audience,
    campaigns: [...campaigns.values()],
    growth: [...growth.values()].sort((a, b) => a.day.localeCompare(b.day)),
  });
  signal.throwIfAborted();
  await writeJsonFileAtomic(reportPath(home), next);
}
