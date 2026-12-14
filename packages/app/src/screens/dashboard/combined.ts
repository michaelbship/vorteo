import type { DashboardSample } from "@getpaseo/protocol/messages";
import { DASHBOARD_HOUR_MS, latestDashboardSamplesByHour, type DashboardBucket } from "./history";

const LOCAL_METRICS = new Map([
  ["workspaces", "workspaces"],
  ["projects", "projectRegistrations"],
  ["tokens", "tokens"],
  ["apiUsd", "apiUsd"],
  ["reporting", "reporting"],
  ["intervalTokens", "intervalTokens"],
  ["intervalApiUsd", "intervalApiUsd"],
]);
const REPOSITORY_METRIC =
  /^(?:factory-[^:]+|releases|closed|arrivals|oldest|open|qualifiedMerges|firstAdmissions|oldestOpenDays|issueClosures):[^:]+$/;

export interface DashboardSource {
  serverId: string;
  samples: readonly DashboardSample[];
}

export interface DashboardCoverage {
  byHour: ReadonlyMap<number, Record<string, number>>;
  total: number;
}

export function dashboardPointContributors(
  coverage: DashboardCoverage,
  metric: string,
  point: DashboardBucket,
  dailyInterval: boolean,
): number {
  if (!dailyInterval) {
    const at = point.sample?.at;
    return at ? (coverage.byHour.get(Date.parse(at))?.[metric] ?? 0) : 0;
  }
  let reported = 0;
  for (let offset = 0; offset < 24; offset++) {
    reported += coverage.byHour.get(point.start + offset * DASHBOARD_HOUR_MS)?.[metric] ?? 0;
  }
  return reported;
}

export function campaignStatus(key: string) {
  const match = /^newsletterCampaignStatus:([^:]+):([^:]+)$/.exec(key);
  return match ? { id: match[1]!, status: match[2]! } : undefined;
}

export function sharedMetricIdentity(key: string): string | undefined {
  const campaign = /^newsletterCampaign[^:]+:([^:]+)(?::[^:]+)?$/.exec(key);
  if (campaign) return "campaign:" + campaign[1];
  if (LOCAL_METRICS.has(key)) return undefined;
  return key.toLowerCase();
}

export function combineDashboardSources(sources: readonly DashboardSource[]) {
  const hourly = new Map<number, { sample: DashboardSample; counts: Record<string, number> }>();
  const repositories = new Map<string, { hour: number; serverId: string }>();
  const sharedByServer = new Map<string, Set<string>>();
  let latestObservedAt: string | undefined;
  for (const source of sources) {
    const sourceKeys = new Set<string>();
    for (const [hour, sample] of latestDashboardSamplesByHour(source.samples)) {
      if (
        (!latestObservedAt || Date.parse(sample.at) > Date.parse(latestObservedAt)) &&
        Object.keys(sample.values).some((key) => LOCAL_METRICS.has(key))
      ) {
        latestObservedAt = sample.at;
      }
      let bucket = hourly.get(hour);
      if (!bucket) {
        bucket = {
          sample: {
            at: new Date(hour * DASHBOARD_HOUR_MS).toISOString(),
            values: {},
            unavailable: [],
          },
          counts: {},
        };
        hourly.set(hour, bucket);
      }
      for (const [key, value] of Object.entries(sample.values)) {
        const metric = LOCAL_METRICS.get(key);
        if (metric) {
          const values = bucket.sample.values;
          values[metric] = (values[metric] ?? 0) + value;
          bucket.counts[metric] = (bucket.counts[metric] ?? 0) + 1;
          continue;
        }
        const identity = sharedMetricIdentity(key);
        if (!identity) continue;
        if (!REPOSITORY_METRIC.test(key)) {
          sourceKeys.add(identity);
          continue;
        }
        const previous = repositories.get(identity);
        if (
          !previous ||
          hour > previous.hour ||
          (hour === previous.hour && source.serverId < previous.serverId)
        ) {
          repositories.set(identity, { hour, serverId: source.serverId });
        }
      }
    }
    if (sourceKeys.size) sharedByServer.set(source.serverId, sourceKeys);
  }
  for (const [identity, { serverId }] of repositories) {
    const keys = sharedByServer.get(serverId) ?? new Set<string>();
    keys.add(identity);
    sharedByServer.set(serverId, keys);
  }
  const observations = [...hourly].sort(([left], [right]) => left - right);
  return {
    samples: observations.map(([, bucket]) => bucket.sample),
    coverage: {
      byHour: new Map(
        observations.map(([hour, bucket]) => [hour * DASHBOARD_HOUR_MS, bucket.counts]),
      ),
      total: sources.length,
    },
    sharedByServer,
    latestObservedAt,
  };
}
