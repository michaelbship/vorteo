import type { DashboardSample } from "@getpaseo/protocol/messages";
import type { DashboardCoverage } from "./combined";
import { DASHBOARD_HOUR_MS, latestDashboardSamplesByHour } from "./history";

const DAY_MS = 24 * DASHBOARD_HOUR_MS;

export const DASHBOARD_RANGES = ["1", "7", "30", "90", "all"] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];
export const DASHBOARD_RANGE_LABELS: Record<DashboardRange, string> = {
  "1": "24 h",
  "7": "7 d",
  "30": "30 d",
  "90": "90 d",
  all: "All",
};

export const VORTEO_PROJECT = "Vorteo System";
export const MIRA_PROJECT = "Mira";
export const NEWSLETTER_PROJECT = "Terran Almanac";
const OTHER_PROJECT = "Other metrics";

// Repository projects that are better known by another name.
const REPOSITORY_ALIASES: Record<string, string> = {
  "terran-labs/syn3h": MIRA_PROJECT,
  "terran-labs/vorteo": VORTEO_PROJECT,
};
const INSTALLATION_KEYS = new Set([
  "workspaces",
  "projects",
  "projectRegistrations",
  "tokens",
  "apiUsd",
  "intervalTokens",
  "intervalApiUsd",
  "reporting",
  "threads",
]);
const REPOSITORY_KEY = /^[A-Za-z-]+:([^/:\s]+\/[^/:\s]+)$/;

function isNewsletterKey(key: string) {
  return key === "subscribers" || key.startsWith("newsletter");
}

/**
 * Identifies the project a collected dashboard metric belongs to. Repository projects use the
 * lowercased owner/repository as their identity and the repository name as their label.
 */
export function dashboardMetricProject(key: string): { id: string; name: string } {
  const named = (name: string) => ({ id: name, name });
  if (INSTALLATION_KEYS.has(key)) return named(VORTEO_PROJECT);
  if (key.startsWith("syn") || key.startsWith("mira")) return named(MIRA_PROJECT);
  if (isNewsletterKey(key)) return named(NEWSLETTER_PROJECT);
  const repository = REPOSITORY_KEY.exec(key)?.[1]?.toLowerCase();
  if (!repository) return named(OTHER_PROJECT);
  const alias = REPOSITORY_ALIASES[repository];
  return alias ? named(alias) : { id: repository, name: repository.split("/")[1]! };
}

function primaryMetric(project: string, keys: readonly string[]) {
  const preferred: Record<string, (key: string) => boolean> = {
    [MIRA_PROJECT]: (key) => key === "synPlayers",
    [NEWSLETTER_PROJECT]: (key) => key === "newsletterEligible" || key === "subscribers",
    [VORTEO_PROJECT]: (key) => key === "workspaces",
  };
  const match = preferred[project] ?? ((key: string) => key.startsWith("releases:"));
  return keys.find(match) ?? keys[0];
}

export interface DashboardProjectGroup {
  /** Stable identity, used by the project filter. */
  id: string;
  /** Display label; the full owner/repository when two repositories share a name. */
  name: string;
  /** Undefined only for a project shown from non-metric data, such as the newsletter portfolio. */
  primary: string | undefined;
  keys: string[];
}

/**
 * Regroups collected metric keys by project. The primary key comes first; other keys keep their
 * order. Projects are sorted by label and a project without metrics is absent unless its name is
 * listed in `include`.
 */
export function groupDashboardMetrics(
  keys: readonly string[],
  include: readonly string[] = [],
): DashboardProjectGroup[] {
  const byProject = new Map<string, { name: string; keys: string[] }>(
    include.map((name) => [name, { name, keys: [] }]),
  );
  for (const key of keys) {
    const { id, name } = dashboardMetricProject(key);
    const group = byProject.get(id) ?? { name, keys: [] };
    group.keys.push(key);
    byProject.set(id, group);
  }
  const names = new Map<string, number>();
  for (const { name } of byProject.values()) names.set(name, (names.get(name) ?? 0) + 1);
  return [...byProject]
    .map(([id, group]) => {
      const primary = primaryMetric(id, group.keys);
      return {
        id,
        name: (names.get(group.name) ?? 0) > 1 ? id : group.name,
        primary,
        keys: primary ? [primary, ...group.keys.filter((k) => k !== primary)] : [],
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Days covered by a range. "All" spans every UTC calendar day holding a saved sample, matching
 * the UTC day buckets the charts use.
 */
export function dashboardRangeDays(range: DashboardRange, samples: readonly DashboardSample[]) {
  if (range !== "all") return Number(range);
  const days = samples.map((sample) => Math.floor(Date.parse(sample.at) / DAY_MS));
  if (days.length === 0) return 1;
  return Math.max(...days) - Math.min(...days) + 1;
}

export interface DashboardCostSummary {
  value: number | undefined;
  label: string;
  /** Environment-hours, or environments for the all-thread total, that reported. */
  observed: number;
  expected: number;
  unit: "environment-hours" | "hours" | "environments";
}

/**
 * apiUsd sums every recorded thread's latest reported cost, so it is a lifetime total. A range
 * shows the sum of hourly intervalApiUsd observations inside the window instead. Coverage, when
 * given, counts the environments behind each combined hour so a partial sum says it is partial.
 */
export function dashboardCost(
  samples: readonly DashboardSample[],
  range: DashboardRange,
  now: number,
  coverage?: DashboardCoverage,
): DashboardCostSummary {
  const hours = latestDashboardSamplesByHour(samples);
  const environments = coverage?.total ?? 1;
  const contributors = (sample: DashboardSample, key: string) =>
    coverage ? (coverage.byHour.get(Date.parse(sample.at))?.[key] ?? 0) : 1;
  if (range === "all") {
    const latest = hours.get(Math.max(...hours.keys()));
    const value = latest?.values.apiUsd;
    return {
      value,
      label: "Modeled API-equivalent cost, all recorded threads",
      observed: latest && value !== undefined ? contributors(latest, "apiUsd") : 0,
      expected: environments,
      unit: "environments",
    };
  }
  const since = now - Number(range) * DAY_MS;
  let value: number | undefined;
  let observed = 0;
  for (const sample of hours.values()) {
    const at = Date.parse(sample.at);
    const reported = sample.values.intervalApiUsd;
    if (reported === undefined || at <= since || at > now) continue;
    value = (value ?? 0) + reported;
    observed += contributors(sample, "intervalApiUsd");
  }
  return {
    value,
    label: "Modeled API-equivalent cost, last " + DASHBOARD_RANGE_LABELS[range],
    observed,
    expected: Number(range) * 24 * environments,
    unit: coverage ? "environment-hours" : "hours",
  };
}
