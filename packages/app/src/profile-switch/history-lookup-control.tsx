import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";

interface HistoryLookupControlProps {
  serverId: string;
  agentId: string;
  switchId: string;
}

const SCOPE_TEXT = {
  all: "message.profileSwitch.historyLookup.all",
  "this-provider": "message.profileSwitch.historyLookup.thisProvider",
  off: "message.profileSwitch.historyLookup.off",
} as const;

/**
 * Under the thread's latest switch: what the new session may look up of earlier history, and a
 * way to turn lookups off for good. There is no way to turn them back on.
 */
export function HistoryLookupControl({ serverId, agentId, switchId }: HistoryLookupControlProps) {
  const { t } = useTranslation();
  const scope = useSessionStore((state) => {
    const lookup = state.sessions[serverId]?.agents.get(agentId)?.historyLookup;
    return lookup?.switchId === switchId ? lookup.scope : null;
  });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const turnOff = useCallback(async () => {
    const client = useSessionStore.getState().sessions[serverId]?.client;
    if (!client) return;
    setBusy(true);
    setError(null);
    try {
      await client.disableHistoryLookups(agentId);
      setConfirming(false);
    } catch (cause) {
      setError(toErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }, [serverId, agentId]);
  const ask = useCallback(() => setConfirming(true), []);
  const cancel = useCallback(() => setConfirming(false), []);
  if (scope !== "all" && scope !== "this-provider" && scope !== "off") return null;
  let message: string = t(SCOPE_TEXT[scope]);
  if (confirming) message = t("message.profileSwitch.historyLookup.confirm");
  return (
    <View style={styles.control} testID="history-lookup-control">
      <Text style={styles.message}>{error ?? message}</Text>
      {scope === "off" ? null : (
        <View style={styles.actions}>
          {confirming ? (
            <>
              <Button variant="ghost" size="md" onPress={cancel} disabled={busy}>
                {t("message.profileSwitch.historyLookup.cancel")}
              </Button>
              <Button
                variant="outline"
                size="md"
                loading={busy}
                onPress={turnOff}
                testID="history-lookup-turn-off-confirm"
              >
                {t("message.profileSwitch.historyLookup.confirmAction")}
              </Button>
            </>
          ) : (
            <Button variant="outline" size="md" onPress={ask} testID="history-lookup-turn-off">
              {t("message.profileSwitch.historyLookup.turnOff")}
            </Button>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  control: { gap: theme.spacing[2], paddingTop: theme.spacing[3] },
  message: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  actions: { flexDirection: "row", gap: theme.spacing[2], alignSelf: "flex-start" },
}));
