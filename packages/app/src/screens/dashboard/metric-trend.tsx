import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { DashboardSample } from "@getpaseo/protocol/messages";
import { dashboardPointContributors, type DashboardCoverage } from "./combined";
import { isDashboardIntervalMetric, type DashboardBucket } from "./history";
import { metricValue } from "./metric-format";

export interface DashboardMetricWindow {
  latest: DashboardSample | undefined;
  points: DashboardBucket[];
  days: number;
  coverage?: DashboardCoverage;
}

function formatChartTime(time: number, dateOnly: boolean) {
  const iso = new Date(time).toISOString();
  return dateOnly ? iso.slice(0, 10) : iso.slice(0, 10) + " " + iso.slice(11, 16) + " UTC";
}

/** The chart values and the coverage description behind one metric's trend. */
function metricSeries(id: string, { points, days, coverage }: DashboardMetricWindow) {
  const daily = days > 1;
  const dailyInterval = daily && isDashboardIntervalMetric(id);
  const values = points.map((point) => {
    const interval = point.intervals?.get(id);
    return {
      start: point.start,
      reported: coverage
        ? dashboardPointContributors(coverage, id, point, dailyInterval)
        : interval?.hours,
      asOf: point.sample?.at,
      value: dailyInterval ? interval?.sum : point.sample?.values[id],
    };
  });
  let chartTitle = "Hourly observations (UTC)";
  if (daily) {
    chartTitle = dailyInterval
      ? "Daily observed sums (UTC)"
      : "Last hourly observation of each day (UTC)";
  }
  const expected = (coverage?.total ?? 1) * (dailyInterval ? 24 : 1);
  const intervalUnit = coverage ? "environment-hours" : "hours";
  const description = values.map(({ start, value, reported, asOf }) => {
    const period = formatChartTime(start, daily);
    if (value === undefined) return period + ", gap";
    const formatted = period + ", " + metricValue(id, value);
    if (dailyInterval)
      return formatted + ", " + reported + " of " + expected + " " + intervalUnit + " observed";
    if (daily && asOf)
      return (
        formatted +
        ", as of " +
        formatChartTime(Date.parse(asOf), false) +
        (coverage ? ", " + reported + " of " + expected + " environments reported" : "")
      );
    if (coverage) return formatted + ", " + reported + " of " + expected + " environments reported";
    return formatted;
  });
  return { values, expected, chartTitle, description, dailyInterval, intervalUnit };
}

/** Coverage text for a metric's current value, when environments or hours are missing. */
export function metricCoverage(id: string, window: DashboardMetricWindow): string | undefined {
  const { latest, coverage } = window;
  const series = metricSeries(id, window);
  if (series.dailyInterval) {
    const reported = series.values.at(-1)?.reported ?? 0;
    if (reported >= series.expected) return undefined;
    return "Latest UTC day · " + reported + " of " + series.expected + " " + series.intervalUnit;
  }
  if (!coverage || !latest) return undefined;
  const reported = coverage.byHour.get(Date.parse(latest.at))?.[id] ?? 0;
  return reported < coverage.total
    ? reported + " of " + coverage.total + " environments reported"
    : undefined;
}

export function MetricTrend({
  id,
  window,
  height = 24,
}: {
  id: string;
  window: DashboardMetricWindow;
  height?: number;
}) {
  const { values, expected, chartTitle, description } = metricSeries(id, window);
  const max = Math.max(0, ...values.map(({ value }) => value ?? 0));
  const partial = Boolean(window.coverage);
  if (!values.some(({ value }) => value !== undefined)) {
    return <Text style={styles.muted}>No trend</Text>;
  }
  return (
    <View
      style={[styles.chart, { height }]}
      accessible
      accessibilityLabel={[chartTitle, ...description].join(". ")}
    >
      {values.map(({ start, value, reported }) => (
        <View key={start} style={styles.slot}>
          {value !== undefined && (
            <View
              style={[
                styles.bar,
                partial && (reported ?? 0) < expected && styles.partialBar,
                { height: Math.max(1, (height * value) / (max || 1)) },
              ]}
            />
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  chart: { alignItems: "flex-end", flexDirection: "row", minWidth: 60 },
  slot: { flex: 1, alignItems: "center" },
  bar: { width: "75%", backgroundColor: theme.colors.foregroundMuted },
  partialBar: { opacity: 0.45 },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
