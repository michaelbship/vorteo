import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import {
  ActionFooter,
  ActionFooterLeading,
  ActionFooterTrailing,
} from "@/components/ui/action-footer";
import { Alert } from "@/components/ui/alert";
import { Bullet, BulletList } from "@/components/ui/bullet-list";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { toErrorMessage } from "@/utils/error-messages";

/** Progress the owner reports while a switch that first stops the turn is underway. */
export type ProfileSwitchStage = "stopping" | "switching";

/**
 * What the thread is expected to keep: its whole native session, or a record of it handed to a
 * new session. The daemon decides; a session it cannot move becomes a record, which the sheet
 * says under the session. `unknown` is a move whose outcome the app cannot judge; the sheet then
 * names no outcome in its lead and lists the whole session as conditional, with the fallback.
 */
export type ProfileSwitchCarry = "session" | "record" | "unknown";

export interface ProfileSwitchRequest {
  /** Cancel the running turn, and decline its permission requests, before switching. */
  stopTurn: boolean;
  afterTurnId?: string;
  onStage: (stage: ProfileSwitchStage) => void;
  /** The owner's answer to the history-lookup question; absent when it was not asked. */
  historyLookups?: boolean;
}

interface ProfileSwitchSheetProps {
  profileName: string;
  /**
   * The thread has a running turn. The daemon refuses a plain switch then, so
   * the sheet offers to stop the turn first. A leftover permission request
   * without a running turn keeps the plain switch and the daemon's refusal.
   */
  busy: boolean;
  afterTurnId?: string;
  carries: ProfileSwitchCarry;
  /**
   * The host's record for a new session holds the latest summary and tool activity besides
   * recent messages. Older hosts copy recent messages only.
   */
  fullerRecord?: boolean;
  /**
   * Whether to ask if the new session may look up the thread's earlier tool results, which the
   * target may be another vendor's, and the answer to start at: on, unless the owner declined on
   * an earlier switch of the thread.
   */
  historyQuestion?: { asks: boolean; startsOn: boolean };
  /** Resolves once the daemon accepts the switch; the owner then closes the sheet. */
  onSwitch: (request: ProfileSwitchRequest) => Promise<void>;
  onNewTask?: () => void;
  onClose: () => void;
}

type SwitchState =
  | { status: "idle" }
  | { status: "pending"; stage: ProfileSwitchStage }
  | { status: "failed"; error: string };

/** What a new session receives: the host's fuller record, or recent messages on older hosts. */
function RecordPoints({ fullerRecord }: { fullerRecord: boolean }) {
  const { t } = useTranslation();
  if (!fullerRecord) {
    return (
      <Bullet testID="profile-switch-goes-record">
        {t("message.profileSwitch.confirm.goes.recentMessages")}
      </Bullet>
    );
  }
  return (
    <>
      <Bullet testID="profile-switch-goes-record">
        {t("message.profileSwitch.confirm.goes.messages")}
      </Bullet>
      <Bullet testID="profile-switch-goes-tool-activity">
        {t("message.profileSwitch.confirm.goes.toolActivity")}
      </Bullet>
    </>
  );
}

/** What goes with the thread, what stays behind and what to keep in mind, for the move in hand. */
function CarrySummary({
  profileName,
  carries,
  fullerRecord,
}: {
  profileName: string;
  carries: ProfileSwitchCarry;
  fullerRecord: boolean;
}) {
  const { t } = useTranslation();
  // A move that may keep the whole session lists it first, with what changes if it cannot.
  const mayCarry = carries !== "record";
  return (
    <>
      <Text style={styles.lead}>
        {t(`message.profileSwitch.confirm.lead.${carries}`, { name: profileName })}
      </Text>
      <BulletList
        label={t("message.profileSwitch.confirm.goes.label")}
        testID="profile-switch-goes"
      >
        {mayCarry ? (
          <>
            <Bullet testID={`profile-switch-goes-${carries}`}>
              {carries === "session"
                ? t("message.profileSwitch.confirm.goes.session")
                : t("message.profileSwitch.confirm.goes.sessionIfMovable")}
            </Bullet>
            <Bullet nested>{t("message.profileSwitch.confirm.goes.sessionFallback")}</Bullet>
            <Bullet nested testID="profile-switch-fallback-stays">
              {t("message.profileSwitch.confirm.goes.sessionFallbackStays")}
            </Bullet>
          </>
        ) : (
          <RecordPoints fullerRecord={fullerRecord} />
        )}
        <Bullet>{t("message.profileSwitch.confirm.goes.thread")}</Bullet>
      </BulletList>
      {mayCarry ? null : (
        <BulletList
          label={t("message.profileSwitch.confirm.stays.label")}
          testID="profile-switch-stays"
        >
          <Bullet>{t("message.profileSwitch.confirm.stays.toolResults")}</Bullet>
          <Bullet>{t("message.profileSwitch.confirm.stays.attachments")}</Bullet>
          <Bullet>{t("message.profileSwitch.confirm.stays.providerState")}</Bullet>
        </BulletList>
      )}
      <BulletList label={t("message.profileSwitch.confirm.mind.label")}>
        {mayCarry ? null : (
          <Bullet testID="profile-switch-sensitive">
            {t("message.profileSwitch.confirm.mind.sensitive")}
          </Bullet>
        )}
        <Bullet>{t("message.profileSwitch.confirm.mind.tokens")}</Bullet>
        <Bullet>{t("message.profileSwitch.confirm.mind.when")}</Bullet>
      </BulletList>
    </>
  );
}

/** What stopping the running turn does before the switch. */
function BusyNotice({ canWait }: { canWait: boolean }) {
  const { t } = useTranslation();
  const steps = useMemo(
    () => (
      <View style={styles.busySteps}>
        {canWait ? (
          <Text style={styles.busyLead}>{t("message.profileSwitch.confirm.busy.wait")}</Text>
        ) : null}
        <Text style={styles.busyLead}>{t("message.profileSwitch.confirm.busy.lead")}</Text>
        <BulletList>
          <Bullet>{t("message.profileSwitch.confirm.busy.cancels")}</Bullet>
          <Bullet>{t("message.profileSwitch.confirm.busy.declines")}</Bullet>
          <Bullet>{t("message.profileSwitch.confirm.busy.pauses")}</Bullet>
          <Bullet nested>{t("message.profileSwitch.confirm.busy.resume")}</Bullet>
        </BulletList>
      </View>
    ),
    [t, canWait],
  );
  return (
    <Alert
      variant="warning"
      title={t("message.profileSwitch.confirm.busy.title")}
      description={steps}
      testID="profile-switch-busy"
    />
  );
}

/** Confirms moving the current thread to another account instead of starting a successor task. */
export function ProfileSwitchSheet({
  profileName,
  busy,
  afterTurnId,
  carries,
  fullerRecord = false,
  historyQuestion,
  onSwitch,
  onNewTask,
  onClose,
}: ProfileSwitchSheetProps) {
  const { t } = useTranslation();
  const [state, setState] = useState<SwitchState>({ status: "idle" });
  const asksHistoryLookups = historyQuestion?.asks === true;
  const startsOn = historyQuestion?.startsOn !== false;
  const [historyLookups, setHistoryLookups] = useState(startsOn);
  const pending = state.status === "pending";
  const header = useMemo(
    () => ({ title: t("message.profileSwitch.confirm.title", { name: profileName }) }),
    [t, profileName],
  );
  const close = useCallback(() => {
    if (!pending) onClose();
  }, [pending, onClose]);
  const startNewTask = useCallback(() => {
    if (!pending) onNewTask?.();
  }, [pending, onNewTask]);
  const submit = useCallback(
    (waitForTurn?: string) => {
      if (pending) return;
      // Decide at press time: the busy flag clears mid-request once the stop lands.
      const stopTurn = busy && !waitForTurn;
      setState({ status: "pending", stage: stopTurn ? "stopping" : "switching" });
      onSwitch({
        stopTurn,
        ...(waitForTurn ? { afterTurnId: waitForTurn } : {}),
        ...(asksHistoryLookups ? { historyLookups } : {}),
        onStage: (stage) =>
          setState((current) =>
            current.status === "pending" ? { status: "pending", stage } : current,
          ),
      }).catch((error: unknown) => setState({ status: "failed", error: toErrorMessage(error) }));
    },
    [pending, busy, onSwitch, asksHistoryLookups, historyLookups],
  );
  let submitLabel = t("message.profileSwitch.confirm.switch");
  if (state.status === "pending") {
    submitLabel =
      state.stage === "stopping"
        ? t("message.profileSwitch.confirm.stopping")
        : t("message.profileSwitch.confirm.switching");
  } else if (busy) {
    submitLabel = t("message.profileSwitch.confirm.stopAndSwitch");
  }
  const submitNow = useCallback(() => submit(), [submit]);
  const submitLater = useCallback(() => {
    if (afterTurnId) submit(afterTurnId);
  }, [afterTurnId, submit]);
  const footer = useMemo(
    () => (
      <ActionFooter style={styles.actions}>
        <ActionFooterLeading>
          <Button variant="ghost" onPress={close} disabled={pending}>
            {t("common.actions.cancel")}
          </Button>
        </ActionFooterLeading>
        <ActionFooterTrailing>
          {busy && afterTurnId ? (
            <Button
              variant="outline"
              onPress={submitLater}
              disabled={pending}
              testID="profile-switch-after-turn"
            >
              {t("message.profileSwitch.confirm.afterTurn")}
            </Button>
          ) : null}
          {onNewTask && !busy ? (
            <Button
              variant="outline"
              onPress={startNewTask}
              disabled={pending}
              testID="profile-switch-new-task"
            >
              {t("message.profileSwitch.confirm.newTask")}
            </Button>
          ) : null}
          <Button onPress={submitNow} loading={pending} testID="profile-switch-confirm">
            {submitLabel}
          </Button>
        </ActionFooterTrailing>
      </ActionFooter>
    ),
    [
      close,
      startNewTask,
      submitNow,
      submitLater,
      pending,
      submitLabel,
      t,
      onNewTask,
      busy,
      afterTurnId,
    ],
  );
  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={close}
      desktopMaxWidth={560}
      footer={footer}
      testID="profile-switch-sheet"
    >
      <View style={styles.body}>
        <CarrySummary profileName={profileName} carries={carries} fullerRecord={fullerRecord} />
        {asksHistoryLookups ? (
          <View style={styles.option}>
            <Text style={styles.optionText}>
              {t("message.profileSwitch.confirm.historyLookups")}
              {startsOn ? "" : ` ${t("message.profileSwitch.confirm.historyLookupsDeclined")}`}
            </Text>
            <Switch
              value={historyLookups}
              onValueChange={setHistoryLookups}
              disabled={pending}
              accessibilityLabel={t("message.profileSwitch.confirm.historyLookups")}
              testID="profile-switch-history-lookups"
            />
          </View>
        ) : null}
        {busy && !pending ? <BusyNotice canWait={Boolean(afterTurnId)} /> : null}
        {state.status === "failed" ? (
          <Alert variant="error" description={state.error} testID="profile-switch-error" />
        ) : null}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { padding: theme.spacing[4], gap: theme.spacing[4] },
  lead: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  busySteps: { gap: theme.spacing[1.5] },
  busyLead: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  option: { flexDirection: "row", alignItems: "center", gap: theme.spacing[3] },
  optionText: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
