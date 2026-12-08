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
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { toErrorMessage } from "@/utils/error-messages";

/** Progress the owner reports while a switch that first stops the turn is underway. */
export type ProfileSwitchStage = "stopping" | "switching";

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
  /**
   * Whether to ask if the new session may look up the thread's earlier tool results, which the
   * target may be another vendor's, and the answer to start at: on, unless the owner declined on
   * an earlier switch of the thread.
   */
  historyQuestion?: { asks: boolean; startsOn: boolean };
  /**
   * The daemon carries a goal across the switch where it can and marks the switch where it
   * cannot. Older daemons leave the goal behind without saying so.
   */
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

/** Confirms moving the current thread to another account instead of starting a successor task. */
export function ProfileSwitchSheet({
  profileName,
  busy,
  historyQuestion,
  goalFollows,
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
        <Text style={styles.text}>{t("message.profileSwitch.confirm.warning")}</Text>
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
        {busy && !pending ? (
          <Alert
            variant="warning"
            description={t(
              goalFollows
                ? "message.profileSwitch.confirm.busyGoalFollows"
                : "message.profileSwitch.confirm.busy",
            )}
            testID="profile-switch-busy"
          />
        ) : null}
        {state.status === "failed" ? (
          <Alert variant="error" description={state.error} testID="profile-switch-error" />
        ) : null}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { padding: theme.spacing[4], gap: theme.spacing[3] },
  text: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  option: { flexDirection: "row", alignItems: "center", gap: theme.spacing[3] },
  optionText: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
