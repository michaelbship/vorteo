import { SettingsSection } from "@/components/settings/headings/settings-section";
import { NativeSettingsRowContext } from "@/components/settings/reveal-context";
import { useCallback, useContext } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SettingsStatusLine } from "@/components/settings/settings-status-line";
import type {
  UpdateChannel,
  UpdateMode,
  UpgradeWaitLimit,
  UpgradeStatus,
} from "@getpaseo/protocol/installation-upgrades";
import { Button } from "@/components/ui/button";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { settingsStyles } from "@/styles/settings";
import { toErrorMessage } from "@/utils/error-messages";
import { formatTimeAgo } from "@/utils/time";
import { useVortonTouch } from "@/vorton-touch";
import type { InstallationClient } from "@/execution-installation/client";
import { useInstallationOwnerClient } from "@/execution-installation/panel";
import {
  InstallationUpgradeDetails,
  UpgradeAcknowledgeButton,
  UpgradeDecisionButtons,
} from "@/execution-installation/installation-upgrade-card";
import { healthCardAnchorProps } from "@/execution-installation/health-cards";
import type { InstallationUpgrade } from "@getpaseo/protocol/installation-upgrades";
import {
  activeUpgrade,
  failedUpgradeResolution,
  failedUpgradeTitle,
  failedUpgradesNeedingReview,
  shownFinishedUpgrade,
  supportsUpdatePolicy,
  upgradeCanBeDismissed,
  upgradeFailureDetail,
  upgradeApprovalText,
  upgradeOffer,
} from "@/execution-installation/installation-upgrades-model";
import {
  useInstallationUpgradeActions,
  useInstallationUpgradeStatus,
} from "@/execution-installation/use-installation-upgrades";
import type { VortonUpdate } from "./check";

const MODE_OPTIONS: SegmentedControlOption<UpdateMode>[] = [
  { value: "manual", label: "Ask me", testID: "installation-update-mode-manual" },
  {
    value: "automatic",
    label: "Install automatically",
    testID: "installation-update-mode-automatic",
  },
];

const WAIT_LIMITS: SegmentedControlOption<UpgradeWaitLimit>[] = [
  { value: "1h", label: "1 hour" },
  { value: "6h", label: "6 hours" },
  { value: "24h", label: "24 hours" },
  { value: "off", label: "Off" },
];

const CHANNEL_OPTIONS: SegmentedControlOption<UpdateChannel>[] = [
  { value: "stable", label: "Stable", testID: "installation-update-channel-stable" },
  { value: "beta", label: "Beta", testID: "installation-update-channel-beta" },
];

/**
 * Release upgrades run by the installation coordinator. Renders nothing when controls are
 * locked or the coordinator predates upgrades; the agent update task remains for those cases.
 */
export function InstallationUpgradeSection({ update }: { update: VortonUpdate | undefined }) {
  const client = useInstallationOwnerClient();
  const status = useInstallationUpgradeStatus(client);
  const { create } = useInstallationUpgradeActions(client);
  const register = useContext(NativeSettingsRowContext);
  const statusRef = useCallback(
    (row: View | null) => register?.("maintenance.updates.status", row),
    [register],
  );
  const offer = upgradeOffer({
    status: status.data,
    latestRelease: update?.latestRelease,
    updateAvailable: update?.status === "available",
  });
  const start = useCallback(() => {
    if (offer) create.mutate(offer);
  }, [create, offer]);
  if (!client || !status.data?.available) return null;
  const shown = activeUpgrade(status.data) ?? shownFinishedUpgrade(status.data);
  const open = failedUpgradesNeedingReview(status.data);
  const failures = open.filter((upgrade) => upgrade.id !== shown?.id);
  const shownFailure = open.some((upgrade) => upgrade.id === shown?.id);
  const anchorStatus = shownFailure && failures.length === 0;
  const policy = supportsUpdatePolicy(status.data);
  return (
    <View
      style={[styles.body, settingsStyles.rowBorder]}
      testID="installation-upgrade-section"
      {...(failures.length || anchorStatus ? null : healthCardAnchorProps("updates", "upgrades"))}
    >
      {failures.length ? (
        <View
          {...healthCardAnchorProps("updates", "upgrades")}
          testID="installation-upgrade-failures"
        >
          {failures.map((upgrade) => (
            <FailedUpgrade
              key={upgrade.id}
              client={client}
              upgrade={upgrade}
              status={status.data}
            />
          ))}
        </View>
      ) : null}
      {policy ? (
        <SettingsSection title="Installation preferences" flush>
          <UpdatePolicyControls client={client} status={status.data} />
        </SettingsSection>
      ) : null}
      {offer ? (
        <>
          <Text style={styles.hint}>
            {`System services can update to ${offer} after you review it. ${upgradeApprovalText(status.data.container, policy, status.data.upgrades)}`}
          </Text>
          <View style={styles.actions}>
            <Button
              size="md"
              onPress={start}
              loading={create.isPending}
              disabled={create.isPending}
              testID="installation-upgrade-start"
            >
              {`Update to ${offer}`}
            </Button>
          </View>
        </>
      ) : null}
      <View ref={statusRef} collapsable={false}>
        <SettingsSection title="Installation status" flush>
          {shown ? (
            <View {...(anchorStatus ? healthCardAnchorProps("updates", "upgrades") : null)}>
              <InstallationUpgradeDetails client={client} upgrade={shown} status={status.data} />
              {shownFailure ? (
                <FailureResolution client={client} upgrade={shown} status={status.data} />
              ) : null}
            </View>
          ) : (
            <Text style={styles.hint}>No installation in progress</Text>
          )}
        </SettingsSection>
      </View>
      <SettingsStatusLine message={create.error ? toErrorMessage(create.error) : null} />
    </View>
  );
}

/** One failed upgrade that still counts on the Health list, with why it failed. */
function FailedUpgrade({
  client,
  upgrade,
  status,
}: {
  client: InstallationClient;
  upgrade: InstallationUpgrade;
  status: UpgradeStatus | null | undefined;
}) {
  return (
    <View style={styles.failure} testID={`installation-upgrade-failure-${upgrade.id}`}>
      <Text style={settingsStyles.rowTitle}>{failedUpgradeTitle(upgrade)}</Text>
      <Text selectable style={styles.hint}>
        {`${formatTimeAgo(new Date(upgrade.createdAt))}: ${upgradeFailureDetail(upgrade)}`}
      </Text>
      {upgrade.safeWait && status && !activeUpgrade(status) ? (
        <UpgradeDecisionButtons client={client} upgrade={upgrade} status={status} />
      ) : null}
      <FailureResolution client={client} upgrade={upgrade} status={status} />
    </View>
  );
}

function FailureResolution({
  client,
  upgrade,
  status,
}: {
  client: InstallationClient;
  upgrade: InstallationUpgrade;
  status: UpgradeStatus | null | undefined;
}) {
  return (
    <>
      <Text style={styles.hint}>{failedUpgradeResolution(upgrade, status)}</Text>
      {upgradeCanBeDismissed(upgrade, status) ? (
        <UpgradeAcknowledgeButton
          client={client}
          upgrade={upgrade}
          accessibilityLabel="Dismiss failed Vorteo update"
        />
      ) : null}
    </>
  );
}

/** Update mode, channel and the coordinator's last check, for coordinators with a policy. */
function UpdatePolicyControls({
  client,
  status,
}: {
  client: InstallationClient;
  status: UpgradeStatus;
}) {
  const controlSize = useVortonTouch() ? "md" : "sm";
  const { changePolicy } = useInstallationUpgradeActions(client);
  const setMode = useCallback((mode: UpdateMode) => changePolicy.mutate({ mode }), [changePolicy]);
  const setChannel = useCallback(
    (channel: UpdateChannel) => changePolicy.mutate({ channel }),
    [changePolicy],
  );
  const setLimit = useCallback(
    (waitLimit: UpgradeWaitLimit) => changePolicy.mutate({ waitLimit }),
    [changePolicy],
  );
  const policy = status.policy;
  if (!policy) return null;
  const error = changePolicy.error;
  return (
    <View style={styles.policy} testID="installation-update-policy">
      <View style={styles.control}>
        <View style={styles.controlText}>
          <Text style={settingsStyles.rowTitle}>Automatic installation</Text>
          <Text style={styles.hint}>
            Automatic installs wait for current work to finish. Security fixes follow the same
            choice.
          </Text>
        </View>
        <SegmentedControl
          options={MODE_OPTIONS}
          value={policy.mode}
          onValueChange={setMode}
          size={controlSize}
          testID="installation-update-mode"
        />
      </View>
      <View style={styles.control}>
        <View style={styles.controlText}>
          <Text style={settingsStyles.rowTitle}>Release channel</Text>
          <Text style={styles.hint}>Beta gets releases first.</Text>
        </View>
        <SegmentedControl
          options={CHANNEL_OPTIONS}
          value={policy.channel}
          onValueChange={setChannel}
          size={controlSize}
          testID="installation-update-channel"
        />
      </View>
      {policy.waitLimit ? (
        <View style={styles.control}>
          <View style={styles.controlText}>
            <Text style={settingsStyles.rowTitle}>Installation wait limit</Text>
            <Text style={styles.hint}>
              Stop waiting for Host or Dev after this long without progress. Keep completed steps
              and notify me to retry. Applies to current waits.
            </Text>
          </View>
          <SegmentedControl
            options={WAIT_LIMITS}
            value={policy.waitLimit}
            onValueChange={setLimit}
            size={controlSize}
            testID="installation-wait-limit"
          />
        </View>
      ) : null}
      <View style={styles.control}>
        <Text style={[styles.hint, styles.controlText]} testID="installation-update-last-check">
          {lastCheckText(status)}
        </Text>
      </View>
      <SettingsStatusLine message={error ? toErrorMessage(error) : null} />
    </View>
  );
}

function lastCheckText(status: UpgradeStatus): string {
  const check = status.check;
  if (!check?.checkedAt) return "The installation has not checked for updates yet.";
  const when = `Last checked ${formatTimeAgo(new Date(check.checkedAt))}`;
  if (check.error) return `${when}. The check failed: ${check.error}`;
  if (check.latest) return `${when}. ${check.latest.release} is available.`;
  return `${when}. Vorteo is up to date.`;
}

const styles = StyleSheet.create((theme) => ({
  body: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    gap: theme.spacing[2],
  },
  policy: { gap: theme.spacing[3], paddingBottom: theme.spacing[1] },
  control: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  controlText: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  hint: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  failure: { gap: theme.spacing[1], paddingBottom: theme.spacing[2] },
}));
