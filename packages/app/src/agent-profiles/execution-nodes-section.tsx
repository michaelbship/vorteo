import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { resolveProfileNodeAccess, type AgentProfile } from "@getpaseo/protocol/agent-profile";
import { Button } from "@/components/ui/button";
import { useReportActionError } from "@/hooks/use-action-error";
import { useHosts } from "@/runtime/host-runtime";
import { ExecutionNodeRows, useStage1NodeSelection } from "./account-preset-menu";

function keepEnvironment() {}

export function ComposerExecutionNodesSection({
  serverId,
  activeAgentId,
  profile,
  onSelectEnvironment,
}: {
  serverId: string | null;
  activeAgentId?: string;
  profile?: AgentProfile;
  onSelectEnvironment?: (serverId: string) => void;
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
          {profileAccess?.mode === "none" ? (
            <Text style={styles.hint}>From the profile · Chat only</Text>
          ) : null}
          {profileAccess?.mode === "selected" ? (
            <Text style={styles.hint}>
              {[
                "From the profile",
                profileAccess.includeMainHost ? "Home" : null,
                ...profileAccess.nodeIds.map(
                  (id) =>
                    selection.remoteNodes.find((node) => node.nodeId === id)?.label ??
                    "Unavailable Node",
                ),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          ) : null}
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
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
