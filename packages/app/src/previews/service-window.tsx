import { useEffect, useState } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useSessionStore } from "@/stores/session-store";
import { openExternalUrl } from "@/utils/open-external-url";
import { privateServiceUrl } from "./model";
import { PreviewWindow } from "./preview-window";
import { SNAPSHOT_FRAME_AVAILABLE, SnapshotFrame } from "./snapshot-frame";

interface Destination {
  url: string;
  title: string;
}

export function useServiceWindow(serverId: string, workspaceId: string | null | undefined) {
  const [page, setPage] = useState<Destination | null>(null);
  const close = useStableEvent(() => setPage(null));
  const resolve = useStableEvent((url?: string) => {
    if (!SNAPSHOT_FRAME_AVAILABLE || typeof window === "undefined" || !url) return null;
    const workspaces = useSessionStore.getState().sessions[serverId]?.workspaces;
    return privateServiceUrl(url, workspaceId, workspaces?.values(), window.location.origin);
  });
  const tryOpen = useStableEvent((url: string, title?: string) => {
    const src = resolve(url);
    if (!src) return false;
    setPage({ url: src, title: title || "Live preview" });
    return true;
  });

  // Only an open viewer follows reservation changes. A closed row does no registry scans.
  const registry = useSessionStore((state) =>
    page ? state.sessions[serverId]?.workspaces : undefined,
  );
  const active =
    page && privateServiceUrl(page.url, workspaceId, registry?.values(), window.location.origin);
  useEffect(() => {
    if (page && !active) close();
  }, [active, close, page]);
  const open = useStableEvent(() => {
    if (active) void openExternalUrl(active);
  });
  const viewer =
    page && active ? (
      <PreviewWindow title={page.title} canOpen onOpen={open} onClose={close} review={browserHint}>
        <SnapshotFrame src={active} kind="url" title={page.title} testID="live-service-frame" />
      </PreviewWindow>
    ) : null;
  return { resolve, tryOpen, viewer };
}

const styles = StyleSheet.create((theme) => ({
  hint: { color: theme.colors.foregroundMuted },
}));

function BrowserHint() {
  return (
    <Text style={styles.hint}>If the page is blank or needs sign-in, choose Open in browser.</Text>
  );
}

const browserHint = <BrowserHint />;
