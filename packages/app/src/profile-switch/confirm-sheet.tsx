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
 * says under the session.
 */
export type ProfileSwitchCarry = "session" | "record";

export interface ProfileSwitchRequest {
  /** Cancel the running turn, and decline its permission requests, before switching. */
  stopTurn: boolean;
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
  carries: ProfileSwitchCarry;
  /**
   * Whether to ask if the new session may look up the thread's earlier tool results, which the
   * target may be another vendor's, and the answer to start at: on, unless the owner declined on
   * an earlier switch of the thread.
   */
  historyQuestion?: { asks: boolean; startsOn: boolean };
  /** The host deals with the thread's goal on a switch, so the sheet says to check it after. */
  goalFollows?: boolean;
  /** Resolves once the daemon accepts the switch; the owner then closes the sheet. */
  onSwitch: (request: ProfileSwitchRequest) => Promise<void>;
  onNewTask?: () => void;
  onClose: () => void;
}

type SwitchState =
  | { status: "idle" }
  | { status: "pending"; stage: ProfileSwitchStage }
  | { status: "failed"; error: string };

/** What goes with the thread and what stays behind, for the move in hand. */
function CarrySummary({
  profileName,
  carries,
  pointsToLookups,
}: {
  profileName: string;
  carries: ProfileSwitchCarry;
  pointsToLookups: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Text style={styles.lead}>
        {t(`message.profileSwitch.confirm.lead.${carries}`, { name: profileName })}
      </Text>
      <BulletList
        label={t("message.profileSwitch.confirm.goes.label")}
        testID="profile-switch-goes"
      >
        {carries === "session" ? (
          <>
            <Bullet testID="profile-switch-goes-session">
              {t("message.profileSwitch.confirm.goes.session")}
            </Bullet>
            <Bullet nested>{t("message.profileSwitch.confirm.goes.sessionFallback")}</Bullet>
          </>
        ) : (
          <>
            <Bullet testID="profile-switch-goes-record">
              {t("message.profileSwitch.confirm.goes.messages")}
            </Bullet>
            <Bullet>{t("message.profileSwitch.confirm.goes.ran")}</Bullet>
          </>
        )}
        <Bullet>{t("message.profileSwitch.confirm.goes.thread")}</Bullet>
      </BulletList>
      {carries === "record" ? (
        <BulletList
          label={t("message.profileSwitch.confirm.stays.label")}
          testID="profile-switch-stays"
        >
          <Bullet>{t("message.profileSwitch.confirm.stays.toolResults")}</Bullet>
          {pointsToLookups ? (
            <Bullet nested testID="profile-switch-lookup-pointer">
              {t("message.profileSwitch.confirm.stays.toolResultsLookup")}
            </Bullet>
          ) : null}
          <Bullet>{t("message.profileSwitch.confirm.stays.attachments")}</Bullet>
          <Bullet>{t("message.profileSwitch.confirm.stays.providerState")}</Bullet>
        </BulletList>
      ) : null}
    </>
  );
}

/** The owner's answer to whether the new session may look up earlier tool results. */
function LookupOption({
  value,
  onValueChange,
  disabled,
  declinedBefore,
}: {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled: boolean;
  declinedBefore: boolean;
}) {
  const { t } = useTranslation();
  const label = t("message.profileSwitch.confirm.lookups.label");
  return (
    <View style={styles.option}>
      <View style={styles.optionHead}>
        <Text style={styles.optionLabel}>{label}</Text>
        <Switch
          value={value}
          onValueChange={onValueChange}
          disabled={disabled}
          accessibilityLabel={label}
          testID="profile-switch-history-lookups"
        />
      </View>
      <BulletList>
        <Bullet>{t("message.profileSwitch.confirm.lookups.onRequest")}</Bullet>
        <Bullet>{t("message.profileSwitch.confirm.lookups.offOnly")}</Bullet>
        {declinedBefore ? (
          <Bullet testID="profile-switch-lookups-declined">
            {t("message.profileSwitch.confirm.lookups.declined")}
          </Bullet>
        ) : null}
      </BulletList>
    </View>
  );
}

/** What stopping the running turn does before the switch. */
function BusyNotice({ goalFollows }: { goalFollows: boolean }) {
  const { t } = useTranslation();
  const steps = useMemo(
    () => (
      <View style={styles.busySteps}>
        <Text style={styles.busyLead}>{t("message.profileSwitch.confirm.busy.lead")}</Text>
        <BulletList>
          <Bullet>{t("message.profileSwitch.confirm.busy.cancels")}</Bullet>
          <Bullet>{t("message.profileSwitch.confirm.busy.declines")}</Bullet>
          <Bullet>{t("message.profileSwitch.confirm.busy.pauses")}</Bullet>
          {goalFollows ? null : (
            <Bullet nested>{t("message.profileSwitch.confirm.busy.resume")}</Bullet>
          )}
        </BulletList>
      </View>
    ),
    [t, goalFollows],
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
  carries,
  historyQuestion,
  goalFollows = false,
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
  const submit = useCallback(() => {
    if (pending) return;
    // Decide at press time: the busy flag clears mid-request once the stop lands.
    const stopTurn = busy;
    setState({ status: "pending", stage: stopTurn ? "stopping" : "switching" });
    onSwitch({
      stopTurn,
      ...(asksHistoryLookups ? { historyLookups } : {}),
      onStage: (stage) =>
        setState((current) =>
          current.status === "pending" ? { status: "pending", stage } : current,
        ),
    }).catch((error: unknown) => setState({ status: "failed", error: toErrorMessage(error) }));
  }, [pending, busy, onSwitch, asksHistoryLookups, historyLookups]);
  let submitLabel = t("message.profileSwitch.confirm.switch");
  if (state.status === "pending") {
    submitLabel =
      state.stage === "stopping"
        ? t("message.profileSwitch.confirm.stopping")
        : t("message.profileSwitch.confirm.switching");
  } else if (busy) {
    submitLabel = t("message.profileSwitch.confirm.stopAndSwitch");
  }
  const footer = useMemo(
    () => (
      <ActionFooter style={styles.actions}>
        <ActionFooterLeading>
          <Button variant="ghost" onPress={close} disabled={pending}>
            {t("common.actions.cancel")}
          </Button>
        </ActionFooterLeading>
        <ActionFooterTrailing>
          {onNewTask ? (
            <Button
              variant="outline"
              onPress={startNewTask}
              disabled={pending}
              testID="profile-switch-new-task"
            >
              {t("message.profileSwitch.confirm.newTask")}
            </Button>
          ) : null}
          <Button onPress={submit} loading={pending} testID="profile-switch-confirm">
            {submitLabel}
          </Button>
        </ActionFooterTrailing>
      </ActionFooter>
    ),
    [close, startNewTask, submit, pending, submitLabel, t, onNewTask],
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
        <CarrySummary
          profileName={profileName}
          carries={carries}
          pointsToLookups={asksHistoryLookups}
        />
        {asksHistoryLookups ? (
          <LookupOption
            value={historyLookups}
            onValueChange={setHistoryLookups}
            disabled={pending}
            declinedBefore={!startsOn}
          />
        ) : null}
        <BulletList label={t("message.profileSwitch.confirm.mind.label")}>
          <Bullet>{t("message.profileSwitch.confirm.mind.tokens")}</Bullet>
          <Bullet>{t("message.profileSwitch.confirm.mind.when")}</Bullet>
          {goalFollows ? (
            <Bullet testID="profile-switch-goal">
              {t("message.profileSwitch.confirm.mind.goal")}
            </Bullet>
          ) : null}
        </BulletList>
        {busy && !pending ? <BusyNotice goalFollows={goalFollows} /> : null}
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
  option: { gap: theme.spacing[1.5] },
  optionHead: { flexDirection: "row", alignItems: "center", gap: theme.spacing[3] },
  optionLabel: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  busySteps: { gap: theme.spacing[1.5] },
  busyLead: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
