import AsyncStorage from "@/storage/app-storage";
import { useCallback } from "react";
import type { PreviewVersion } from "@getpaseo/protocol/previews";
import { useFetchQuery } from "@/data/query";
import { useSeenIds } from "@/hooks/use-seen-ids";
import { useSessionStore } from "@/stores/session-store";
import { awaitsReview } from "./model";

/** When this device started keeping track of opened artifacts. Written once, on first use. */
const TRACKING_SINCE_KEY = "artifact-review-since";

/** Opened versions are kept per workspace, so opening one in any thread clears it everywhere. */
export function artifactSeenKey(serverId: string, workspaceKey: string): string {
  return `artifact-seen:${JSON.stringify([serverId, workspaceKey])}`;
}

async function readTrackingSince(): Promise<string> {
  const stored = await AsyncStorage.getItem(TRACKING_SINCE_KEY);
  if (stored && Number.isFinite(Date.parse(stored))) return stored;
  const now = new Date().toISOString();
  await AsyncStorage.setItem(TRACKING_SINCE_KEY, now);
  return now;
}

/**
 * Which artifact versions wait for review on this device, the way the journal tracks unread
 * entries: a version is marked until it is opened here. Nothing is marked while the stored state
 * is loading or cannot be read.
 */
export function useArtifactReview(serverId: string, workspaceKey: string) {
  const since = useFetchQuery({
    dataShape: "value",
    immutableWhen: () => true,
    queryKey: ["artifact-review-since"],
    queryFn: readTrackingSince,
  });
  const { seen, canTrack, markSeen } = useSeenIds(artifactSeenKey(serverId, workspaceKey));
  const trackingSince = canTrack ? (since.data ?? null) : null;
  const waits = useCallback(
    (version: PreviewVersion) => awaitsReview(version, seen, trackingSince),
    [seen, trackingSince],
  );
  return { awaitsReview: waits, markSeen };
}

/** The same, for the workspace a thread belongs to; a thread without one keeps its own. */
export function useThreadArtifactReview(serverId: string, agentId: string) {
  const workspaceKey = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agentDetails.get(agentId) ?? session?.agents.get(agentId);
    return agent?.workspaceId ?? agentId;
  });
  return useArtifactReview(serverId, workspaceKey);
}
