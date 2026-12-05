import { useCallback, useRef } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useQueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { RenamableWorkspace } from "./workspace-rename-modal";
import { toErrorMessage } from "@/utils/error-messages";

interface Props {
  workspace: RenamableWorkspace;
  onSelect: (title: string) => void;
  disabled: boolean;
}

interface ListProps {
  queryKey: readonly unknown[];
  fetchTitles: (regenerate: boolean) => Promise<string[]>;
  onSelect: (title: string) => void;
  disabled: boolean;
  /** Prefix for test IDs, such as `workspace-title`. */
  testIDPrefix: string;
}

const SuggestionSpinner = withUnistyles(LoadingSpinner, (theme) => ({
  color: theme.colors.foregroundMuted,
}));

export function WorkspaceTitleSuggestions(props: Props) {
  // COMPAT(workspaceTitleSuggestions): added in v0.7.2, remove gate after 2027-03-10.
  const supported = useHostFeature(props.workspace.serverId, "workspaceTitleSuggestions");
  if (!supported) {
    return (
      <Alert
        variant="warning"
        tinted
        title="Title suggestions unavailable"
        description="Reconnect to refresh the host's capabilities. If suggestions remain unavailable, update the host and choose an available model in Metadata generation."
        testID="workspace-title-warning"
      />
    );
  }
  return <AvailableSuggestions {...props} />;
}

function AvailableSuggestions({ workspace, onSelect, disabled }: Props) {
  const { serverId, workspaceId } = workspace;
  const fetchTitles = useCallback(
    async (regenerate: boolean) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) throw new Error("Host disconnected. Reconnect and try again.");
      return client.suggestWorkspaceTitles(workspaceId, regenerate);
    },
    [serverId, workspaceId],
  );
  return (
    <TitleSuggestionList
      queryKey={["workspace-title-suggestions", serverId, workspaceId]}
      fetchTitles={fetchTitles}
      onSelect={onSelect}
      disabled={disabled}
      testIDPrefix="workspace-title"
    />
  );
}

/**
 * Names for an agent's tab from its first message. Older hosts lack the request, and the
 * dialog renames without suggestions there, as it always has.
 */
export function AgentTitleSuggestions(props: {
  serverId: string;
  agentId: string;
  onSelect: (title: string) => void;
  disabled: boolean;
}) {
  // COMPAT(agentTitleSuggestions): added 2026-12-05, remove gate after 2027-06-05.
  const supported = useHostFeature(props.serverId, "agentTitleSuggestions");
  const { serverId, agentId } = props;
  const fetchTitles = useCallback(
    async (regenerate: boolean) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) throw new Error("Host disconnected. Reconnect and try again.");
      return client.suggestAgentTitles(agentId, regenerate);
    },
    [serverId, agentId],
  );
  if (!supported) return null;
  return (
    <TitleSuggestionList
      queryKey={["agent-title-suggestions", serverId, agentId]}
      fetchTitles={fetchTitles}
      onSelect={props.onSelect}
      disabled={props.disabled}
      testIDPrefix="agent-title"
    />
  );
}

function TitleSuggestionList({
  queryKey,
  fetchTitles,
  onSelect,
  disabled,
  testIDPrefix,
}: ListProps) {
  const queryClient = useQueryClient();
  const refreshRequested = useRef(false);
  const cached = queryClient.getQueryState(queryKey);
  const suggestions = useFetchQuery({
    dataShape: "value",
    enabled: !cached?.data || Date.now() - cached.dataUpdatedAt >= 30 * 60_000,
    queryKey,
    queryFn: async () => {
      // Only the Regenerate button requests new alternatives.
      const regenerate = refreshRequested.current;
      refreshRequested.current = false;
      return fetchTitles(regenerate);
    },
    staleTimeMs: 30 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const refetch = suggestions.refetch;
  const regenerate = useCallback(() => {
    refreshRequested.current = true;
    void refetch({ cancelRefetch: false });
  }, [refetch]);
  const showError = suggestions.isError && !suggestions.isFetching;
  const showTitles = !suggestions.isError && !suggestions.isFetching;
  return (
    <View style={styles.body} testID={`${testIDPrefix}-suggestions`}>
      <View style={styles.header}>
        <Text style={styles.hint}>Suggested titles</Text>
        <Button
          variant="ghost"
          size="md"
          onPress={regenerate}
          disabled={disabled || suggestions.isFetching}
          testID={`${testIDPrefix}-regenerate`}
        >
          {suggestions.isError ? "Retry" : "Regenerate"}
        </Button>
      </View>
      <View style={styles.slots} testID={`${testIDPrefix}-suggestion-slots`}>
        {suggestions.isFetching ? (
          <View
            style={styles.status}
            accessibilityLiveRegion="polite"
            accessibilityLabel="Generating title suggestions"
          >
            <SuggestionSpinner size="small" />
            <Text style={styles.hint}>Generating suggestions...</Text>
          </View>
        ) : null}
        {showError ? (
          <Alert
            variant="warning"
            tinted
            title="Could not generate title suggestions"
            description={toErrorMessage(suggestions.error)}
            testID={`${testIDPrefix}-warning`}
          />
        ) : null}
        {showTitles
          ? suggestions.data?.map((title) => (
              <SuggestedTitle key={title} title={title} disabled={disabled} onSelect={onSelect} />
            ))
          : null}
      </View>
    </View>
  );
}

function SuggestedTitle({
  title,
  disabled,
  onSelect,
}: Pick<Props, "disabled" | "onSelect"> & { title: string }) {
  const select = useCallback(() => onSelect(title), [onSelect, title]);
  return (
    <Button
      variant="ghost"
      size="sm"
      style={styles.suggestion}
      textStyle={styles.suggestionText}
      disabled={disabled}
      onPress={select}
      accessibilityLabel={title}
    >
      <Text numberOfLines={2}>{title}</Text>
    </Button>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { marginVertical: theme.spacing[3] },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  // Reserve room for three titles, but allow long warnings to wrap at larger text sizes.
  slots: { minHeight: Math.max(32, theme.fontSize.base * 2 + 4) * 3 },
  status: { flex: 1, alignItems: "center", justifyContent: "center", gap: theme.spacing[2] },
  suggestion: {
    justifyContent: "flex-start",
    minHeight: 32,
    height: Math.max(32, theme.fontSize.base * 2 + 4),
    paddingVertical: 0,
  },
  suggestionText: {
    textAlign: "left",
    flex: 1,
    lineHeight: theme.fontSize.base,
  },
}));
