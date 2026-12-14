import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { DASHBOARD_HOUR_MS, getDashboardWindow } from "./history";
import { DASHBOARD_AVAILABILITY, type DashboardEnvironment } from "./use-dashboard";
import { dashboardSourcesState } from "./attention-model";

const EXPANDED = { expanded: true };
const COLLAPSED = { expanded: false };

function environmentStatus(environment: DashboardEnvironment) {
  const { samples, query, availability } = environment;
  const latest = getDashboardWindow(samples, 1).latest;
  const stale = latest && Date.now() - Date.parse(latest.at) >= 2 * DASHBOARD_HOUR_MS;
  let status: string | undefined;
  if (query.data?.access === "denied") status = "Dashboard access denied";
  else if (availability !== "available") status = DASHBOARD_AVAILABILITY[availability];
  else if (query.isError) status = "Could not refresh dashboard data";
  else if (stale) status = "Observation overdue";
  else if (!latest) {
    status = query.isPending ? "Loading dashboard data..." : "Waiting for first observation";
  }
  const issues = (status ? 1 : 0) + (latest?.unavailable.length ?? 0);
  const namedSources = environment.namedSourcesReported ? latest?.namedSources : undefined;
  return { latest, status, issues, namedSources };
}

function EnvironmentStatus({ environment }: { environment: DashboardEnvironment }) {
  const { latest, status } = environmentStatus(environment);
  const { refetch, isFetching, isError } = environment.query;
  const retry = useCallback(() => void refetch(), [refetch]);
  return (
    <View style={styles.environment}>
      <Text style={styles.text}>
        {environment.label}
        {status ? " · " + status : ""}
      </Text>
      {latest && (
        <Text style={styles.label}>
          {status ? "Last available" : "Latest"} observation ·{" "}
          {new Date(latest.at).toLocaleString()}
        </Text>
      )}
      {latest?.unavailable.map((source) => (
        <Text key={source} style={styles.label}>
          {source}
        </Text>
      ))}
      {environment.availability === "available" && isError && (
        <Button variant="outline" style={styles.retry} loading={isFetching} onPress={retry}>
          Retry
        </Button>
      )}
    </View>
  );
}

/**
 * What sources are, for an owner who set up none. It names only the kinds of service, and stays
 * true whether or not an agent on this installation is set to offer help with them.
 */
function SourcesExplainer() {
  return (
    <View style={styles.explainer} testID="dashboard-sources-explainer">
      <Text style={styles.text}>
        Sources add numbers from outside Vorteo to this Dashboard. They are optional; nothing is
        missing without them.
      </Text>
      <Text style={styles.label}>
        · GitHub repositories: release counts for repositories you name.
      </Text>
      <Text style={styles.label}>
        · A Brevo newsletter: subscribers, signups and campaign results.
      </Text>
      <Text style={styles.label}>
        · Cloudflare Analytics Engine: player and session counts for Mira.
      </Text>
      <Text style={styles.label}>
        Each source is named in dashboard/sources.json, a private settings file on the daemon.
        Repositories use the GitHub sign-in on the daemon; the newsletter and analytics sources read
        their key from a file you place yourself. A new source appears at the next hourly
        collection. An agent on this installation can help you set one up.
      </Text>
    </View>
  );
}

/** One collapsed line for every environment status and unavailable source. */
export function DashboardAttention({
  environments,
}: {
  environments: readonly DashboardEnvironment[];
}) {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((current) => !current), []);
  const state = dashboardSourcesState(environments.map(environmentStatus));
  const issues = state.kind === "attention" ? state.issues : 0;
  let summary = "All sources reporting · " + (open ? "Hide" : "Show") + " sources";
  if (state.kind === "attention")
    summary =
      issues +
      (issues === 1 ? " source needs" : " sources need") +
      " attention · " +
      (open ? "Hide" : "Show") +
      " sources";
  if (state.kind === "none-set-up")
    summary = "No optional sources set up · " + (open ? "Hide" : "What are sources?");
  return (
    <View style={styles.attention}>
      <PressHighlight
        accessibilityRole="button"
        accessibilityState={open ? EXPANDED : COLLAPSED}
        style={styles.summary}
        onPress={toggle}
      >
        <Text style={issues ? styles.alert : styles.label}>{summary}</Text>
      </PressHighlight>
      {open && (
        <View style={styles.list}>
          {state.kind === "none-set-up" && <SourcesExplainer />}
          {environments.map((environment) => (
            <EnvironmentStatus key={environment.serverId} environment={environment} />
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  attention: { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  summary: { minHeight: 44, justifyContent: "center" },
  list: { gap: theme.spacing[3], paddingBottom: theme.spacing[3] },
  explainer: { gap: theme.spacing[1] },
  environment: { gap: theme.spacing[1] },
  text: { color: theme.colors.foreground },
  label: { color: theme.colors.foregroundMuted },
  alert: { color: theme.colors.destructive },
  retry: { alignSelf: "flex-start" },
}));
