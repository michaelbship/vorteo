import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";

interface HistoryLookupControlProps {
  serverId: string;
  agentId: string;
  switchId: string;
}

type HistoryLookupState = NonNullable<Agent["historyLookup"]>;

const WITHHELD_TEXT: Record<string, string> = {
  "owner-declined": "message.profileSwitch.historyLookup.withheld.ownerDeclined",
  "no-owner-answer": "message.profileSwitch.historyLookup.withheld.noOwnerAnswer",
  unrecorded: "message.profileSwitch.historyLookup.withheld.unrecorded",
};

/**
 * What one switch marker says about history lookups, if anything. A thread that never moved to
 * another vendor shows nothing: its new sessions see only what that vendor already had. The
 * switch before which history stays out says so, and why. The latest switch offers to turn
 * lookups off and, when the boundary is an earlier switch, says lookups reach back to it.
 */
export function historyLookupNote(
  lookup: HistoryLookupState | undefined,
  switchId: string,
): { text: string; turnOff: boolean } | null {
  if (!lookup) return null;
  const latest = lookup.switchId === switchId;
  if (lookup.scope === "off") {
    return latest ? { text: "message.profileSwitch.historyLookup.off", turnOff: false } : null;
  }
  if (lookup.scope === "this-provider") {
    if (lookup.boundarySwitchId === switchId) {
      const text =
        WITHHELD_TEXT[lookup.withheldReason ?? ""] ??
        "message.profileSwitch.historyLookup.withheld.noOwnerAnswer";
      return { text, turnOff: latest };
    }
    return latest
      ? { text: "message.profileSwitch.historyLookup.sinceEarlier", turnOff: true }
      : null;
  }
  if (lookup.scope === "all" && lookup.crossedVendor && latest) {
    return { text: "message.profileSwitch.historyLookup.all", turnOff: true };
  }
  return null;
}

/**
 * Under a switch marker: what later sessions may look up of earlier history, and on the latest
 * switch a way to turn lookups off for good. There is no way to turn them back on.
 */
export function HistoryLookupControl({ serverId, agentId, switchId }: HistoryLookupControlProps) {
  const { t } = useTranslation();
  const lookup = useSessionStore(
    (state) => state.sessions[serverId]?.agents.get(agentId)?.historyLookup,
  );
  const note = historyLookupNote(lookup, switchId);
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
  if (!note) return null;
  let message: string = t(note.text);
  if (confirming) message = t("message.profileSwitch.historyLookup.confirm");
  return (
    <View style={styles.control} testID="history-lookup-control">
      <Text style={styles.message}>{error ?? message}</Text>
      {note.turnOff ? (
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
      ) : null}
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
