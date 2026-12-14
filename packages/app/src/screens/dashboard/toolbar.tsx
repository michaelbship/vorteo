import { useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { DashboardSample } from "@getpaseo/protocol/messages";
import { SearchField } from "@/components/ui/search-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import {
  DASHBOARD_RANGE_LABELS,
  DASHBOARD_RANGES,
  groupDashboardMetrics,
  NEWSLETTER_PROJECT,
  type DashboardRange,
} from "./projects";
import type { DashboardEnvironment } from "./use-dashboard";

const RANGE_OPTIONS: SelectFieldOption<DashboardRange>[] = DASHBOARD_RANGES.map((value) => ({
  id: "range:" + value,
  value,
  label: DASHBOARD_RANGE_LABELS[value],
}));

// Sample histories are immutable query results, so their key sets can be cached by identity.
const keyCache = new WeakMap<readonly DashboardSample[], readonly string[]>();
function sampleKeys(samples: readonly DashboardSample[]) {
  let keys = keyCache.get(samples);
  if (!keys) {
    const set = new Set<string>();
    for (const sample of samples) for (const key of Object.keys(sample.values)) set.add(key);
    keys = [...set];
    keyCache.set(samples, keys);
  }
  return keys;
}

/** Every project with a collected metric in any environment, for the project filter. */
export function useDashboardProjectNames(
  environments: readonly DashboardEnvironment[],
  newsletter: boolean,
): string {
  const keys = new Set(environments.flatMap(({ samples }) => sampleKeys(samples)));
  // A joined string keeps the selector stable across renders with the same projects.
  return groupDashboardMetrics([...keys], newsletter ? [NEWSLETTER_PROJECT] : [])
    .map(({ id, name }) => id + "\t" + name)
    .join("\n");
}

function selectedDisplay<T>(options: readonly SelectFieldOption<T>[], value: T) {
  return options.find((option) => option.value === value) ?? null;
}

/**
 * Project, environment and range dropdowns with the metric search last. A wide page places them
 * at the right of the page header; otherwise they wrap in a fixed row under the title.
 */
export function DashboardToolbar({
  compact,
  environments,
  environmentId,
  chooseEnvironment,
  projects,
  project,
  chooseProject,
  range,
  chooseRange,
  query,
  changeQuery,
}: {
  compact: boolean;
  /** JSON array of [serverId, label] pairs, a stable value that preserves any label text. */
  environments: string;
  environmentId: string | null;
  chooseEnvironment: (id: string | null) => void;
  projects: string;
  project: string | null;
  chooseProject: (project: string | null) => void;
  range: DashboardRange;
  chooseRange: (range: DashboardRange) => void;
  query: string;
  changeQuery: (query: string) => void;
}) {
  const projectOptions = useMemo<SelectFieldOption<string | null>[]>(
    () => [
      { id: "all", value: null, label: "All projects" },
      ...(projects ? projects.split("\n") : []).map((line) => {
        const [id = "", name = ""] = line.split("\t");
        return { id: "project:" + id, value: id, label: name };
      }),
    ],
    [projects],
  );
  const environmentOptions = useMemo<SelectFieldOption<string | null>[]>(
    () => [
      { id: "all", value: null, label: "All environments" },
      ...(JSON.parse(environments) as [string, string][]).map(([id, label]) => ({
        id: "environment:" + id,
        value: id,
        label,
      })),
    ],
    [environments],
  );
  return (
    <View style={compact ? styles.compact : styles.header}>
      <View style={styles.select}>
        <SelectField
          toolbar
          field={false}
          label="Project"
          value={project}
          selectedDisplay={selectedDisplay(projectOptions, project)}
          options={projectOptions}
          onChange={chooseProject}
          placeholder="All projects"
          emptyText="No projects"
        />
      </View>
      <View style={styles.select}>
        <SelectField
          toolbar
          field={false}
          label="Dashboard environment"
          value={environmentId}
          selectedDisplay={selectedDisplay(environmentOptions, environmentId)}
          options={environmentOptions}
          onChange={chooseEnvironment}
          placeholder="All environments"
          emptyText="No environments"
        />
      </View>
      <View style={styles.range}>
        <SelectField
          toolbar
          field={false}
          label="Dashboard time range"
          value={range}
          selectedDisplay={selectedDisplay(RANGE_OPTIONS, range)}
          options={RANGE_OPTIONS}
          onChange={chooseRange}
          placeholder="24 h"
          emptyText="No ranges"
        />
      </View>
      <View style={compact ? styles.compactSearch : styles.search}>
        <SearchField
          value={query}
          onChangeText={changeQuery}
          placeholder="Filter metrics"
          clearAccessibilityLabel="Clear metric filter"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  compact: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  select: { minWidth: 0, maxWidth: 200 },
  range: { minWidth: 0, maxWidth: 110 },
  search: { width: 220 },
  compactSearch: { flexGrow: 1, flexBasis: "100%", minWidth: 0 },
}));
