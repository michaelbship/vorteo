import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronRight } from "lucide-react-native";
import type { DashboardSample } from "@getpaseo/protocol/messages";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { Theme } from "@/styles/theme";
import { useRelativeTimeTick } from "@/usage/use-relative-time-tick";
import { campaignStatus, type DashboardCoverage } from "./combined";
import { getDashboardWindow, isDashboardIntervalMetric } from "./history";
import { isUtcDayMetric, metricTitle, metricValue } from "./metric-format";
import { MetricTrend, metricCoverage, type DashboardMetricWindow } from "./metric-trend";
import { NewsletterPortfolio } from "./newsletter-portfolio";
import { isLegacyNewsletterMetric, type NewsletterSource } from "./newsletter";
import {
  dashboardCost,
  groupDashboardMetrics,
  NEWSLETTER_PROJECT,
  type DashboardRange,
} from "./projects";

const ThemedChevron = withUnistyles(ChevronRight, (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
}));

/** One sample history whose metrics appear on the dashboard. */
export interface DashboardMetricSource {
  id: string;
  label: string;
  samples: readonly DashboardSample[];
  coverage?: DashboardCoverage;
  /** Keys this source contributes; every key when absent. */
  includes?: (key: string) => boolean;
}

interface MetricEntry {
  id: string;
  key: string;
  title: string;
  window: DashboardMetricWindow;
}

interface ProjectEntry {
  id: string;
  name: string;
  metrics: MetricEntry[];
}

const SELECTED = { selected: true };
const EXPANDED = { expanded: true };
const COLLAPSED = { expanded: false };

const UTC_DAY_MS = 86_400_000;

/** The sample's UTC date when a "today" counter comes from an earlier UTC day. */
function staleDay(metric: MetricEntry, now: number) {
  const at = metric.window.latest?.at;
  if (!at || !isUtcDayMetric(metric.key)) return undefined;
  const stale = Math.floor(Date.parse(at) / UTC_DAY_MS) !== Math.floor(now / UTC_DAY_MS);
  return stale ? at.slice(0, 10) : undefined;
}

function currentValue(metric: MetricEntry, now: number) {
  const value = metric.window.latest?.values[metric.key];
  if (value === undefined || staleDay(metric, now)) return "Unavailable";
  return metricValue(metric.key, value);
}

function useMetricEntries(
  sources: readonly DashboardMetricSource[],
  days: number,
  hideNewsletter: boolean,
) {
  return useMemo(() => {
    const entries: MetricEntry[] = [];
    const seen = new Map<string, number>();
    for (const source of sources) {
      const { latest, points, keys } = getDashboardWindow(source.samples, days);
      const window = { latest, points, days, coverage: source.coverage };
      for (const key of keys) {
        if (campaignStatus(key) || (source.includes && !source.includes(key))) continue;
        if (hideNewsletter && isLegacyNewsletterMetric(key)) continue;
        seen.set(key, (seen.get(key) ?? 0) + 1);
        entries.push({
          id: source.id + "\n" + key,
          key,
          title: metricTitle(key, latest?.at),
          window,
        });
      }
    }
    // Name the environment only when two environments report the same key separately.
    for (const entry of entries) {
      if ((seen.get(entry.key) ?? 0) < 2) continue;
      const label = sources.find(({ id }) => entry.id.startsWith(id + "\n"))?.label;
      if (label) entry.title += " · " + label;
    }
    return entries;
  }, [sources, days, hideNewsletter]);
}

function groupEntries(entries: readonly MetricEntry[], include: readonly string[]): ProjectEntry[] {
  const byKey = new Map<string, MetricEntry[]>();
  for (const entry of entries) byKey.set(entry.key, [...(byKey.get(entry.key) ?? []), entry]);
  return groupDashboardMetrics([...byKey.keys()], include).map(({ id, name, keys }) => ({
    id,
    name,
    metrics: keys.flatMap((key) => byKey.get(key) ?? []),
  }));
}

export function DashboardSectionHeading({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.sectionHeading}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {detail && <Text style={styles.muted}>{detail}</Text>}
      <View style={styles.spacer} />
      {children}
    </View>
  );
}

function Vital({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <View style={styles.vital}>
      <Text style={styles.vitalLabel}>{label}</Text>
      <Text style={value === "Unavailable" ? styles.vitalUnavailable : styles.vitalValue}>
        {value}
      </Text>
      {detail && <Text style={styles.small}>{detail}</Text>}
    </View>
  );
}

function partial(observed: number, expected: number, unit: string) {
  return observed < expected ? "Partial · " + observed + " of " + expected + " " + unit : undefined;
}

function Vitals({
  samples,
  coverage,
  range,
  eligible,
}: {
  samples: readonly DashboardSample[];
  coverage: DashboardCoverage | undefined;
  range: DashboardRange;
  eligible: number | undefined;
}) {
  const now = useRelativeTimeTick({ enabled: true });
  const latest = getDashboardWindow(samples, 1).latest;
  const values = latest?.values;
  const cost = dashboardCost(samples, range, now, coverage);
  const reported = latest && coverage?.byHour.get(Date.parse(latest.at));
  const gauge = (key: string) => {
    const value = values?.[key];
    return {
      label: metricTitle(key),
      value: value === undefined ? "Unavailable" : metricValue(key, value),
      // A combined gauge sums only the environments that reported in the latest hour.
      detail:
        coverage && value !== undefined
          ? partial(reported?.[key] ?? 0, coverage.total, "environments reported")
          : undefined,
    };
  };
  const projectKey = values?.projects === undefined ? "projectRegistrations" : "projects";
  return (
    <View style={styles.vitals} accessibilityLabel="Installation vitals">
      <Vital {...gauge(projectKey)} />
      <Vital {...gauge("workspaces")} />
      <Vital {...gauge("reporting")} />
      <Vital
        label={cost.label}
        value={cost.value === undefined ? "Unavailable" : metricValue("apiUsd", cost.value)}
        detail={
          cost.value === undefined
            ? undefined
            : partial(
                cost.observed,
                cost.expected,
                cost.unit === "environments" ? "environments reported" : cost.unit + " observed",
              )
        }
      />
      {eligible !== undefined && (
        <Vital label="Eligible newsletter subscribers" value={eligible.toLocaleString()} />
      )}
    </View>
  );
}

function Hero({
  project,
  portfolio,
  focused,
  dimmed,
  focus,
  now,
}: {
  now: number;
  project: ProjectEntry;
  portfolio: { value: number | undefined } | undefined;
  focused: boolean;
  dimmed: boolean;
  focus: (name: string) => void;
}) {
  const onPress = useCallback(() => focus(project.id), [focus, project.id]);
  const primary = project.metrics[0];
  const portfolioValue = primary ? undefined : portfolio?.value;
  let value = "Unavailable";
  if (primary) value = currentValue(primary, now);
  else if (portfolioValue !== undefined) value = portfolioValue.toLocaleString();
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityState={focused ? SELECTED : undefined}
      accessibilityLabel={"Focus " + project.name}
      style={[styles.hero, dimmed && styles.dimmed]}
      onPress={onPress}
    >
      <Text style={value === "Unavailable" ? styles.heroUnavailable : styles.heroValue}>
        {value}
      </Text>
      <Text style={focused ? styles.heroNameFocused : styles.heroName} numberOfLines={1}>
        {project.name}
      </Text>
      <Text style={styles.muted} numberOfLines={2}>
        {primary?.title ??
          (portfolio ? "Eligible newsletter subscribers" : "Campaign status reported")}
      </Text>
      {primary && <MetricTrend id={primary.key} window={primary.window} height={20} />}
    </PressHighlight>
  );
}

function MetricRow({
  metric,
  primary,
  now,
}: {
  metric: MetricEntry;
  primary: boolean;
  now: number;
}) {
  const compact = useIsCompactFormFactor();
  const coverage = metricCoverage(metric.key, metric.window);
  const value = currentValue(metric, now);
  const stale = staleDay(metric, now);
  return (
    <View style={compact ? styles.metricRowCompact : styles.metricRow}>
      <View style={styles.metricName}>
        <Text style={primary ? styles.text : styles.muted}>
          {metric.title}
          {primary ? "  · primary" : ""}
        </Text>
        {coverage && <Text style={styles.small}>{coverage}</Text>}
        {stale && (
          <Text style={styles.small}>Last observed {stale} UTC; no count yet for today</Text>
        )}
      </View>
      <Text style={value === "Unavailable" ? styles.unavailable : styles.value}>{value}</Text>
      <View style={styles.trend}>
        <MetricTrend id={metric.key} window={metric.window} />
      </View>
    </View>
  );
}

function CampaignStatuses({ samples }: { samples: readonly DashboardSample[] }) {
  const latest = getDashboardWindow(samples, 1).latest;
  if (!latest) return null;
  return Object.entries(latest.values).map(([key, value]) => {
    const campaign = value === 1 ? campaignStatus(key) : undefined;
    if (!campaign) return null;
    return (
      <Text key={key} style={styles.muted}>
        Campaign {campaign.id} · {campaign.status.replaceAll("_", " ").replaceAll("-", " ")}
      </Text>
    );
  });
}

function ProjectRow({
  project,
  open,
  toggle,
  children,
  now,
  portfolio,
}: {
  now: number;
  project: ProjectEntry;
  /** The hero's value for a project shown from newsletter portfolio data. */
  portfolio?: { value: number | undefined };
  open: boolean;
  toggle: (name: string) => void;
  children: ReactNode;
}) {
  const compact = useIsCompactFormFactor();
  const onPress = useCallback(() => toggle(project.id), [toggle, project.id]);
  const primary = project.metrics[0];
  const count = project.metrics.length;
  return (
    <View style={styles.project}>
      <PressHighlight
        accessibilityRole="button"
        accessibilityState={open ? EXPANDED : COLLAPSED}
        style={compact ? styles.projectHeaderCompact : styles.projectHeader}
        onPress={onPress}
      >
        <View style={styles.projectName}>
          <View style={open ? styles.chevronOpen : undefined}>
            <ThemedChevron size={16} />
          </View>
          <Text style={styles.projectTitle} numberOfLines={1}>
            {project.name}
          </Text>
          <Text style={styles.small}>
            {count > 0 && count + (count === 1 ? " metric" : " metrics")}
            {count === 0 && (portfolio ? "Newsletter portfolio" : "Campaign status")}
          </Text>
        </View>
        {primary && <Text style={styles.value}>{currentValue(primary, now)}</Text>}
        {!primary && portfolio && (
          <Text style={portfolio.value === undefined ? styles.unavailable : styles.value}>
            {portfolio.value === undefined ? "Unavailable" : portfolio.value.toLocaleString()}
          </Text>
        )}
        {/* An empty trend column keeps portfolio values aligned with the other rows. */}
        {(primary || portfolio) && (
          <View style={styles.trend}>
            {primary && <MetricTrend id={primary.key} window={primary.window} />}
          </View>
        )}
      </PressHighlight>
      {open && <View style={styles.projectBody}>{children}</View>}
    </View>
  );
}

export interface DashboardMetricsProps {
  sources: readonly DashboardMetricSource[];
  /** The installation-wide samples behind the vitals strip. */
  vitalSamples: readonly DashboardSample[];
  /** Environments behind each combined hour of vitalSamples, when they are combined. */
  vitalCoverage?: DashboardCoverage;
  days: number;
  range: DashboardRange;
  project: string | null;
  setProject: (project: string | null) => void;
  query: string;
  newsletterSource: NewsletterSource | null;
  /** Shown under the accordion, such as workflow coverage notes. */
  footnote?: string;
}

/** Vitals, the per-project numerals and the project accordion for one set of sources. */
export function DashboardMetrics({
  sources,
  vitalSamples,
  vitalCoverage,
  days,
  range,
  project,
  setProject,
  query,
  newsletterSource,
  footnote,
}: DashboardMetricsProps) {
  const now = useRelativeTimeTick({ enabled: true });
  const entries = useMetricEntries(sources, days, Boolean(newsletterSource));
  // A status-only campaign is still a newsletter signal, so its project stays visible.
  const campaignStatusOnly =
    !newsletterSource &&
    sources.some((source) =>
      Object.keys(getDashboardWindow(source.samples, 1).latest?.values ?? {}).some((key) =>
        campaignStatus(key),
      ),
    );
  const newsletterProject = Boolean(newsletterSource) || campaignStatusOnly;
  const projects = useMemo(
    () => groupEntries(entries, newsletterProject ? [NEWSLETTER_PROJECT] : []),
    [entries, newsletterProject],
  );
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback(
    (id: string) =>
      setOpen((current) => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    [],
  );
  const focus = useCallback(
    (id: string) => setProject(project === id ? null : id),
    [project, setProject],
  );
  const needle = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(needle);
  // The portfolio is searchable by its project name, "newsletter" and campaign names.
  const newsletterMatches =
    !needle ||
    matches(NEWSLETTER_PROJECT) ||
    matches("newsletter") ||
    Boolean(newsletterSource?.portfolio.campaigns.some(({ name }) => matches(name)));
  const visible = projects
    .filter(({ id }) => !project || id === project)
    .map(({ id, name, metrics }) => ({
      id,
      name,
      metrics: needle && !matches(name) ? metrics.filter(({ title }) => matches(title)) : metrics,
    }))
    .filter(
      (entry) => entry.metrics.length > 0 || (entry.id === NEWSLETTER_PROJECT && newsletterMatches),
    );
  const allOpen = visible.length > 0 && visible.every(({ id }) => open.has(id));
  const toggleAll = useCallback(
    () => setOpen(allOpen ? new Set() : new Set(visible.map(({ id }) => id))),
    [allOpen, visible],
  );
  const eligible = newsletterSource?.portfolio.audience?.eligible;
  // Portfolio presence is separate from its count: a portfolio without audience data is unavailable.
  const portfolio = useMemo(
    () => (newsletterSource ? { value: eligible } : undefined),
    [newsletterSource, eligible],
  );
  const intervalNote = entries.some(({ key }) => isDashboardIntervalMetric(key));
  return (
    <View style={styles.metrics}>
      <Vitals
        samples={vitalSamples}
        coverage={vitalCoverage}
        range={range}
        eligible={eligible ?? getDashboardWindow(vitalSamples, 1).latest?.values.newsletterEligible}
      />
      <DashboardSectionHeading
        title="Projects"
        detail={visible.length + " of " + projects.length + " shown"}
      />
      {projects.length === 0 && <Text style={styles.muted}>No observations in this range</Text>}
      <View style={styles.heroes}>
        {projects.map((entry) => (
          <Hero
            key={entry.id}
            project={entry}
            portfolio={entry.id === NEWSLETTER_PROJECT ? portfolio : undefined}
            focused={project === entry.id}
            dimmed={!visible.some(({ id }) => id === entry.id)}
            focus={focus}
            now={now}
          />
        ))}
      </View>
      <DashboardSectionHeading title="Metrics by project">
        {visible.length > 0 && (
          <PressHighlight accessibilityRole="button" style={styles.control} onPress={toggleAll}>
            <Text style={styles.action}>{allOpen ? "Collapse all" : "Expand all"}</Text>
          </PressHighlight>
        )}
      </DashboardSectionHeading>
      {visible.length === 0 && projects.length > 0 && (
        <Text style={styles.muted}>No metrics match these filters.</Text>
      )}
      <View>
        {visible.map((entry) => (
          <ProjectRow
            key={entry.id}
            project={entry}
            open={open.has(entry.id) || Boolean(needle)}
            toggle={toggle}
            now={now}
            portfolio={entry.id === NEWSLETTER_PROJECT ? portfolio : undefined}
          >
            {entry.metrics.map((metric, index) => (
              <MetricRow key={metric.id} metric={metric} primary={index === 0} now={now} />
            ))}
            {entry.id === NEWSLETTER_PROJECT &&
              (newsletterSource ? (
                <NewsletterPortfolio key={newsletterSource.serverId} source={newsletterSource} />
              ) : (
                sources.map((source) => (
                  <CampaignStatuses key={source.id} samples={source.samples} />
                ))
              ))}
          </ProjectRow>
        ))}
      </View>
      {intervalNote && (
        <Text style={styles.small}>
          Hourly cost and token changes cover only sessions matched across samples. The first sample
          and session resets can leave gaps.
        </Text>
      )}
      {footnote && <Text style={styles.small}>{footnote}</Text>}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  metrics: { gap: theme.spacing[3] },
  sectionHeading: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: theme.spacing[3],
    marginTop: theme.spacing[6],
    paddingBottom: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    minHeight: 44,
  },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["2xl"],
    fontWeight: theme.fontWeight.normal,
  },
  spacer: { flexGrow: 1 },
  vitals: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: theme.spacing[6],
    rowGap: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  vital: { flexGrow: 1, flexBasis: 150, minWidth: 0, gap: theme.spacing[1] },
  vitalLabel: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  vitalValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["3xl"],
    fontVariant: ["tabular-nums"],
  },
  vitalUnavailable: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.lg },
  heroes: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[6] },
  hero: {
    flexGrow: 1,
    flexBasis: 150,
    maxWidth: 260,
    minWidth: 0,
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[2],
  },
  dimmed: { opacity: 0.35 },
  heroValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["4xl"],
    fontWeight: theme.fontWeight.normal,
    fontVariant: ["tabular-nums"],
  },
  heroUnavailable: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.lg },
  heroName: { color: theme.colors.foreground },
  heroNameFocused: { color: theme.colors.accent },
  control: { minHeight: 44, justifyContent: "center" },
  action: { color: theme.colors.foreground, padding: theme.spacing[2] },
  project: { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  projectHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    minHeight: 44,
    paddingVertical: theme.spacing[2],
  },
  projectHeaderCompact: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
    minHeight: 44,
    paddingVertical: theme.spacing[2],
  },
  projectName: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 200,
    minWidth: 0,
  },
  chevronOpen: { transform: [{ rotate: "90deg" }] },
  projectTitle: { color: theme.colors.foreground, fontSize: theme.fontSize.lg, flexShrink: 1 },
  projectBody: {
    paddingLeft: theme.spacing[6],
    paddingBottom: theme.spacing[3],
    gap: theme.spacing[1],
  },
  metricRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.divider,
  },
  metricRowCompact: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
    paddingVertical: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.divider,
  },
  metricName: { flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0, gap: 2 },
  trend: { width: 120 },
  text: { color: theme.colors.foreground },
  value: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontVariant: ["tabular-nums"],
    minWidth: 90,
  },
  unavailable: { color: theme.colors.foregroundMuted, fontStyle: "italic", minWidth: 90 },
  muted: { color: theme.colors.foregroundMuted },
  small: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
