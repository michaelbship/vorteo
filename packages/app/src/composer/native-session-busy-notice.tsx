import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { NativeSessionRefusal } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { useHostFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";

/** Holders that are desktop programs: closing a window leaves them running and holding on. */
const APP_HOLDERS = new Set([
  "chatgpt_desktop",
  "codex_desktop",
  "vscode_extension",
  "cursor_extension",
]);
const NAMED_HOLDERS = new Set([...APP_HOLDERS, "codex_daemon", "codex_cli", "vorteo"]);

function holderName(t: TFunction, holder: NativeSessionRefusal["holder"]): string {
  if (holder && NAMED_HOLDERS.has(holder.kind))
    return t(`composer.nativeSessionBusy.holders.${holder.kind}`);
  if (holder?.program) return t("composer.nativeSessionBusy.holders.other", holder);
  return t("composer.nativeSessionBusy.holders.unknown");
}

interface NativeSessionBusyNoticeProps {
  serverId: string;
  agentId: string;
  refusal: NativeSessionRefusal;
  /** Sends the draft in the composer again. */
  onSend: () => void;
  sending: boolean;
}

/**
 * A send refused because another program has the thread's native session open. Nothing was
 * sent and the draft stays in the composer. The owner can close that program and try again, or
 * continue in a copy of the conversation, which then carries the draft.
 */
export function NativeSessionBusyNotice({
  serverId,
  agentId,
  refusal,
  onSend,
  sending,
}: NativeSessionBusyNoticeProps) {
  const { t } = useTranslation();
  const hostCanCopy = useHostFeature(serverId, "agentNativeSessionCopy");
  const canCopy = hostCanCopy && refusal.canContinueInCopy === true;
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const continueInCopy = useCallback(async () => {
    const client = useSessionStore.getState().sessions[serverId]?.client;
    if (!client) {
      setCopyError(t("composer.nativeSessionBusy.reconnect"));
      return;
    }
    setCopying(true);
    setCopyError(null);
    try {
      await client.continueAgentInNativeCopy(agentId, refusal.sessionId);
      onSend();
    } catch (error) {
      setCopyError(toErrorMessage(error));
    } finally {
      setCopying(false);
    }
  }, [serverId, agentId, refusal.sessionId, onSend, t]);
  const isApp = refusal.holder ? APP_HOLDERS.has(refusal.holder.kind) : false;
  return (
    <View style={styles.notice} testID="composer-native-session-busy">
      <Text accessibilityRole="alert" style={styles.message}>
        {t("composer.nativeSessionBusy.message", { holder: holderName(t, refusal.holder) })}
      </Text>
      <Text style={styles.hint}>
        {t(isApp ? "composer.nativeSessionBusy.quitApp" : "composer.nativeSessionBusy.closeThere")}
      </Text>
      <View style={styles.actions}>
        <Button
          variant="secondary"
          size="sm"
          loading={sending && !copying}
          disabled={copying}
          onPress={onSend}
          testID="composer-native-session-busy-retry"
        >
          {t("composer.nativeSessionBusy.tryAgain")}
        </Button>
        {canCopy ? (
          <Button
            variant="outline"
            size="sm"
            loading={copying}
            disabled={sending}
            onPress={continueInCopy}
            testID="composer-native-session-busy-copy"
          >
            {t("composer.nativeSessionBusy.continueInCopy")}
          </Button>
        ) : null}
      </View>
      {canCopy ? (
        <Text style={copyError ? styles.message : styles.hint}>
          {copyError ?? t("composer.nativeSessionBusy.copyHint")}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * A send refused because the provider no longer has the thread's saved conversation (Claude
 * deletes transcripts after its retention period). Nothing was sent and the draft stays in the
 * composer. The owner can start a new session in the same thread, which then carries the draft.
 */
export function NativeSessionMissingNotice({
  serverId,
  agentId,
  refusal,
  onSend,
  sending,
}: NativeSessionBusyNoticeProps) {
  const { t } = useTranslation();
  const hostCanStart = useHostFeature(serverId, "agentNativeSessionStartFresh");
  const canStart = hostCanStart && refusal.canStartFresh === true;
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const startFresh = useCallback(async () => {
    const client = useSessionStore.getState().sessions[serverId]?.client;
    if (!client) {
      setStartError(t("composer.nativeSessionBusy.reconnect"));
      return;
    }
    setStarting(true);
    setStartError(null);
    try {
      await client.startAgentNativeSessionFresh(agentId, refusal.sessionId);
      onSend();
    } catch (error) {
      setStartError(toErrorMessage(error));
    } finally {
      setStarting(false);
    }
  }, [serverId, agentId, refusal.sessionId, onSend, t]);
  return (
    <View style={styles.notice} testID="composer-native-session-missing">
      <Text accessibilityRole="alert" style={styles.message}>
        {t("composer.nativeSessionMissing.message")}
      </Text>
      <Text style={styles.hint}>{t("composer.nativeSessionMissing.why")}</Text>
      {canStart ? (
        <>
          <View style={styles.actions}>
            <Button
              variant="outline"
              size="sm"
              loading={starting}
              disabled={sending}
              onPress={startFresh}
              testID="composer-native-session-missing-start"
            >
              {t("composer.nativeSessionMissing.startFresh")}
            </Button>
          </View>
          <Text style={startError ? styles.message : styles.hint}>
            {startError ?? t("composer.nativeSessionMissing.startFreshHint")}
          </Text>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  notice: { gap: theme.spacing[2], paddingBottom: theme.spacing[2] },
  message: { color: theme.colors.palette.red[500], fontSize: theme.fontSize.base },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
}));
