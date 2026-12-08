import type { PreviewVersion } from "@getpaseo/protocol/previews";
import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { GlobalCard } from "@/components/sidebar/global-card-shell";
import { useHosts } from "@/runtime/host-runtime";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import {
  collectGlobalLivePreviews,
  type HostPreviewEntry,
  type LivePreviewRowItem,
} from "./live-preview-model";
import { LivePreviewRow } from "./live-preview-rows";
import { useGlobalLivePreviews } from "./use-previews";

const HEADING_ICON = <TaskCardIcon kind="livePreviews" />;

type SessionState = ReturnType<typeof useSessionStore.getState>;
type HostSession = NonNullable<SessionState["sessions"][string]>;
type HostPreviewSources = Array<string | HostSession["workspaces"] | boolean>;

function selectPreviewHostSources(state: SessionState): HostPreviewSources {
  const sources: HostPreviewSources = [];
  for (const [serverId, session] of Object.entries(state.sessions)) {
    if (!session) continue;
    sources.push(serverId, session.workspaces, session.serverInfo?.features?.artifactsV2 === true);
  }
  return sources;
}

/**
 * Global accordion in the bottom-left sidebar sitting directly above Open questions.
 * Lists every managed Tailscale live preview across all workspaces and connected hosts so
 * the owner can inspect, open, shut down (to free system resources), or restart any preview
 * with a single click from one place.
 */
export function GlobalLivePreviewsCard({ onBeforeNavigate }: { onBeforeNavigate?: () => void }) {
  const sources = useSessionStore(useShallow(selectPreviewHostSources));
  const hosts = useHosts();
  const handleOpenWorkspace = useCallback(
    (item: LivePreviewRowItem) => {
      onBeforeNavigate?.();
      if (item.workspaceId) {
        navigateToWorkspace({ serverId: item.serverId, workspaceId: item.workspaceId });
      } else if (item.artifactAgentId) {
        navigateToAgent({ serverId: item.serverId, agentId: item.artifactAgentId });
      }
    },
    [onBeforeNavigate],
  );

  const hostEntries = useMemo(() => {
    const list: HostPreviewEntry[] = [];
    for (let i = 0; i < sources.length; i += 3) {
      list.push({
        serverId: sources[i] as string,
        workspaces: sources[i + 1] as HostSession["workspaces"],
        artifactsV2: Boolean(sources[i + 2]),
      });
    }
    return list;
  }, [sources]);

  const meta0 = useGlobalLivePreviews(
    hostEntries[0]?.serverId ?? "",
    Boolean(hostEntries[0]?.artifactsV2),
  ).data?.versions;
  const meta1 = useGlobalLivePreviews(
    hostEntries[1]?.serverId ?? "",
    Boolean(hostEntries[1]?.artifactsV2),
  ).data?.versions;
  const meta2 = useGlobalLivePreviews(
    hostEntries[2]?.serverId ?? "",
    Boolean(hostEntries[2]?.artifactsV2),
  ).data?.versions;
  const meta3 = useGlobalLivePreviews(
    hostEntries[3]?.serverId ?? "",
    Boolean(hostEntries[3]?.artifactsV2),
  ).data?.versions;

  const items = useMemo<LivePreviewRowItem[]>(() => {
    const labels = new Map(hosts.map((host) => [host.serverId, host.label]));
    const metaByHost = new Map<string, readonly PreviewVersion[]>();
    const metaSlots = [meta0, meta1, meta2, meta3];
    metaSlots.forEach((slot, idx) => {
      const entry = hostEntries[idx];
      if (entry && slot) metaByHost.set(entry.serverId, slot);
    });
    return collectGlobalLivePreviews(hostEntries, labels, metaByHost);
  }, [hostEntries, hosts, meta0, meta1, meta2, meta3]);

  if (items.length === 0) return null;

  const runningCount = items.filter(
    (item) => item.script?.preview?.state === "ready" && item.script.lifecycle === "running",
  ).length;

  return (
    <GlobalCard
      kind="globalPreviews"
      title="Live previews"
      icon={HEADING_ICON}
      count={items.length}
      countLabel={`${runningCount} active of ${items.length} live ${items.length === 1 ? "preview" : "previews"} across all workspaces`}
      testID="global-live-previews-card"
    >
      <View style={styles.list}>
        {items.map((item) => (
          <LivePreviewRow
            key={item.key}
            item={item}
            compactContext
            onOpenWorkspace={
              item.workspaceId || item.artifactAgentId ? handleOpenWorkspace : undefined
            }
            testIDPrefix="global-live-preview"
          />
        ))}
      </View>
    </GlobalCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: {
    gap: 2,
    paddingHorizontal: theme.spacing[1.5],
    paddingBottom: theme.spacing[1.5],
  },
}));
