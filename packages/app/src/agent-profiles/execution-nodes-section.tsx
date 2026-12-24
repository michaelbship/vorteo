import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { resolveProfileNodeAccess, type AgentProfile } from "@getpaseo/protocol/agent-profile";
import { Button } from "@/components/ui/button";
import { ScrollView } from "@/components/ui/scroll-view";
import { useReportActionError } from "@/hooks/use-action-error";
import { useHosts } from "@/runtime/host-runtime";
import { ExecutionNodeRows, useStage1NodeSelection } from "./account-preset-menu";

function keepEnvironment() {}

function ProfileNodeAccessHint({
  profileAccess,
  remoteNodes,
}: {
  profileAccess: ReturnType<typeof resolveProfileNodeAccess> | null;
  remoteNodes: readonly { nodeId: string; label: string }[];
}) {
  if (profileAccess?.mode === "none") {
    return <Text style={styles.hint}>From the profile · Chat only</Text>;
  }
  if (profileAccess?.mode === "selected") {
    const label = [
      "From the profile",
      profileAccess.includeMainHost ? "Home" : null,
      ...profileAccess.nodeIds.map(
        (id) => remoteNodes.find((node) => node.nodeId === id)?.label ?? "Unavailable Node",
      ),
    ]
      .filter(Boolean)
      .join(" · ");
    return <Text style={styles.hint}>{label}</Text>;
  }
  return null;
}

export function ComposerExecutionNodesSection({
  serverId,
  activeAgentId,
  profile,
  onSelectEnvironment,
  layout = "collapsible",
}: {
  serverId: string | null;
  activeAgentId?: string;
  profile?: AgentProfile;
  onSelectEnvironment?: (serverId: string) => void;
  layout?: "column" | "collapsible";
}) {
  const hosts = useHosts();
  const [expanded, setExpanded] = useState(false);
  const reportError = useReportActionError();
  const selection = useStage1NodeSelection({
    serverId,
    activeAgentId,
    activeServerId: serverId,
    selectEnvironment: onSelectEnvironment ?? keepEnvironment,
    syncDraftKnownNodes: !activeAgentId,
    inComposer: true,
  });
  const toggleNodes = useCallback(() => setExpanded((current) => !current), []);
  const disclosureState = useMemo(() => ({ expanded }), [expanded]);
  const { applyLiveNodes } = selection;
  const applyNodes = useCallback(() => {
    void applyLiveNodes().catch(reportError);
  }, [reportError, applyLiveNodes]);
  if (!serverId) return null;

  const environments = (
    onSelectEnvironment && !activeAgentId
      ? hosts
      : hosts.filter((host) => host.serverId === serverId)
  ).map((host) => ({
    serverId: host.serverId,
    label: host.label,
    available: true,
  }));
  const selectedEnvironments = environments.length
    ? environments
    : [{ serverId, label: "Home", available: true }];

  const profileAccess =
    !activeAgentId && profile?.nodeAccess ? resolveProfileNodeAccess(profile.nodeAccess) : null;

  if (layout === "column") {
    return (
      <View style={styles.columnSection} testID="unified-execution-nodes">
        <View
          style={styles.columnHeading}
          accessible
          accessibilityRole="header"
          accessibilityLabel="Nodes"
          testID="unified-execution-nodes-heading"
        >
          <Text style={styles.columnHeadingText}>Nodes</Text>
        </View>
        <ScrollView
          style={styles.columnScroll}
          contentContainerStyle={styles.columnContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <ProfileNodeAccessHint
            profileAccess={profileAccess}
            remoteNodes={selection.remoteNodes}
          />
          {profileAccess?.mode !== "none" ? (
            <ExecutionNodeRows
              selection={selection}
              environments={selectedEnvironments}
              serverId={serverId}
            />
          ) : null}
        </ScrollView>
        {selection.nodeChanges.length > 0 ? (
          <View style={styles.columnFooter}>
            <Button
              onPress={applyNodes}
              disabled={selection.liveToggleDisabled || selection.nodeUpdateBusy}
              testID="unified-execution-nodes-apply"
            >
              Apply Nodes
            </Button>
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.section} testID="unified-execution-nodes">
      <Button
        variant="ghost"
        onPress={toggleNodes}
        accessibilityState={disclosureState}
        testID="unified-execution-nodes-toggle"
      >
        Nodes
      </Button>
      {expanded ? (
        <>
          <ProfileNodeAccessHint
            profileAccess={profileAccess}
            remoteNodes={selection.remoteNodes}
          />
          {profileAccess?.mode !== "none" ? (
            <ExecutionNodeRows
              selection={selection}
              environments={selectedEnvironments}
              serverId={serverId}
            />
          ) : null}
          {selection.nodeChanges.length > 0 ? (
            <Button
              onPress={applyNodes}
              disabled={selection.liveToggleDisabled || selection.nodeUpdateBusy}
              testID="unified-execution-nodes-apply"
            >
              Apply Nodes
            </Button>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[2] },
  columnSection: {
    flex: 1,
    minHeight: 0,
    gap: theme.spacing[1],
  },
  columnHeading: {
    paddingHorizontal: theme.spacing[2],
    paddingTop: theme.spacing[1],
    paddingBottom: theme.spacing[1],
  },
  columnHeadingText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  columnScroll: {
    flex: 1,
    minHeight: 0,
  },
  columnContent: {
    paddingBottom: theme.spacing[1],
  },
  columnFooter: {
    paddingTop: theme.spacing[2],
    paddingHorizontal: theme.spacing[1],
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[2],
  },
}));
