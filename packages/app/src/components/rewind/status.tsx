import { useMemo, useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SyncedLoader } from "@/components/synced-loader";
import { useToast } from "@/contexts/toast-context";
import type { Agent } from "@/stores/session-store";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useStreamColumnWidthStyle } from "@/agent-stream/columns/column-width";
import type { Theme } from "@/styles/theme";
const Loader = withUnistyles(SyncedLoader);
const loaderColor = (theme: Theme) => ({ color: theme.colors.foreground });
export function RewindProgress({ progress }: { progress: NonNullable<Agent["rewind"]> }) {
  const { t } = useTranslation();

  const column = useStreamColumnWidthStyle();
  const row = useMemo(() => [styles.frame, styles.progress, column], [column]);
  const active = useRetainedPanelActive();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const seconds = Math.max(0, Math.floor((now - progress.startedAt) / 1000));
  const label = seconds >= 10 ? t("rewind.long") : t(`rewind.progress.${progress.mode}`);
  return (
    <View style={row} testID="rewind-progress">
      <Loader size={14} uniProps={loaderColor} />
      <Text style={styles.time}>{t("rewind.elapsed", { seconds })}</Text>
      <Text accessibilityLiveRegion="polite" style={styles.label}>
        {label}
      </Text>
    </View>
  );
}

export function RewindNotice({
  notice,
  client,
  agentId,
}: {
  notice: NonNullable<Agent["rewindNotice"]>;
  client: DaemonClient | null;
  agentId: string;
}) {
  const { t } = useTranslation();
  const column = useStreamColumnWidthStyle();
  const row = useMemo(() => [styles.frame, column], [column]);
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const dismiss = useCallback(async () => {
    if (!client) return;
    setPending(true);
    try {
      await client.cancelAgent(agentId, { dismissRewindId: notice.id });
    } catch {
      toast.error(t("rewind.dismissError"));
    } finally {
      setPending(false);
    }
  }, [client, agentId, notice.id, toast, t]);
  return (
    <View style={row} accessibilityLiveRegion="polite">
      <Alert
        variant={notice.files ? "warning" : "info"}
        title={notice.files ? t("rewind.partial") : t("rewind.stopped")}
        description={notice.files ? t("rewind.fileWarning") : t("rewind.unchanged")}
      >
        <Button
          variant="outline"
          onPress={dismiss}
          loading={pending}
          disabled={!client}
          testID="rewind-dismiss"
        >
          {t("common.actions.dismiss")}
        </Button>
      </Alert>
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  progress: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  time: {
    fontVariant: ["tabular-nums"],
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  label: { flexShrink: 1, fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  frame: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    alignSelf: "center",
    paddingTop: theme.spacing[3],
    paddingBottom: theme.spacing[8],
    paddingHorizontal: theme.spacing[2],
  },
}));
