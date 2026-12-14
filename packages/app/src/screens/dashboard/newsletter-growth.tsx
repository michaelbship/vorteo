import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  DashboardNewsletter,
  DashboardNewsletterGrowthDay,
} from "@getpaseo/protocol/messages";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { useRelativeTimeTick } from "@/usage/use-relative-time-tick";
import { newsletterGrowthWindow } from "./newsletter";

type GrowthValue = (point: DashboardNewsletterGrowthDay) => number | undefined;
interface GrowthOption extends SelectFieldOption<string> {
  read: GrowthValue;
}

const BASE_SERIES: GrowthOption[] = [
  {
    id: "eligible",
    value: "eligible",
    label: "Eligible subscribers",
    read: (point) => point.eligible,
  },
  {
    id: "new",
    value: "new",
    label: "Verified new subscriptions",
    read: (point) => point.newSubscribers,
  },
  {
    id: "additions",
    value: "additions",
    label: "First observed eligible additions",
    read: (point) => point.firstObservedAdditions,
  },
];

function interestSeries(days: ReturnType<typeof newsletterGrowthWindow>): GrowthOption[] {
  const options: GrowthOption[] = [];
  for (const key of ["byInterest", "firstObservedByInterest"] as const) {
    const interests = new Set(days.flatMap(({ point }) => Object.keys(point?.[key] ?? {})));
    const title =
      key === "byInterest" ? "Verified new subscriptions" : "First observed eligible additions";
    for (const name of [...interests].sort((left, right) => left.localeCompare(right))) {
      const id = JSON.stringify([key, name]);
      options.push({
        id,
        value: id,
        label: title + " · " + name,
        read: (point) => point[key]?.[name],
      });
    }
  }
  return options;
}

function formatGrowthValue(value: number | undefined) {
  return value === undefined ? "Unavailable" : value.toLocaleString();
}

export function NewsletterGrowth({ portfolio }: { portfolio: DashboardNewsletter }) {
  const now = useRelativeTimeTick({ enabled: true });
  const days = newsletterGrowthWindow(portfolio, now, 14);
  const [selection, setSelection] = useState<string | null>(null);
  if (!days.length) return <Text style={styles.label}>Daily audience growth is unavailable</Text>;
  const options = [...BASE_SERIES, ...interestSeries(days)];
  const series = options.find(({ id }) => id === selection) ?? BASE_SERIES[0]!;
  const values = days.map(({ day, point }) => ({ day, value: point && series.read(point) }));
  const max = Math.max(1, ...values.map(({ value }) => value ?? 0));
  const latest = values.at(-1)!;
  const trend = values.map(({ day, value }) => day + ", " + formatGrowthValue(value));
  const earliest = values[0]!.day;
  return (
    <View style={styles.section}>
      <Text style={styles.heading}>Daily audience growth</Text>
      <SelectField
        label="Growth measure"
        value={series.value}
        selectedDisplay={series}
        options={options}
        onChange={setSelection}
        placeholder="Choose a growth measure"
        emptyText="No growth measures"
        searchable
      />
      <Text style={styles.label}>
        {earliest} to {latest.day} UTC · Gaps are unavailable
      </Text>
      <View
        style={styles.chart}
        accessible
        accessibilityLabel={[series.label, ...trend].join(". ")}
      >
        {values.map(({ day, value }) => (
          <View key={day} style={styles.slot}>
            {value !== undefined && (
              <View style={[styles.bar, { height: Math.max(1, (36 * value) / max) }]} />
            )}
          </View>
        ))}
      </View>
      <Text style={styles.label}>Latest UTC day · {formatGrowthValue(latest.value)}</Text>
      <Text style={styles.label}>
        First observed additions count eligible contacts seen for the first time, including imports.
        Reactivations are excluded. Coverage begins after the first successful baseline.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[2] },
  heading: { color: theme.colors.foreground, fontSize: theme.fontSize.lg },
  label: { color: theme.colors.foregroundMuted },
  chart: { height: 36, flexDirection: "row", alignItems: "flex-end" },
  slot: { flex: 1, alignItems: "center" },
  bar: { width: "75%", backgroundColor: theme.colors.foregroundMuted },
}));
