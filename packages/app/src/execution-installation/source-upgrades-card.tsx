import { useCallback } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { SourceUpgrade } from "@getpaseo/protocol/installation-upgrades";
import { Button } from "@/components/ui/button";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";
import { useVortonTouch } from "@/vorton-touch";
import { canCancelInstall, canRetryUpgradeWait } from "./installation-upgrades-model";
import { confirmCancelInstall, confirmWaitAction } from "./installation-upgrade-card";
import type { InstallationClient } from "./client";
import { useSourceUpgradeActions, useSourceUpgrades } from "./use-installation-upgrades";

const STATUS: Record<SourceUpgrade["status"], { label: string; variant: StatusBadgeVariant }> = {
  pending: { label: "Waiting", variant: "warning" },
  approved: { label: "Approved", variant: "warning" },
  running: { label: "Installing", variant: "warning" },
  succeeded: { label: "Installed", variant: "success" },
  failed: { label: "Failed", variant: "error" },
  rejected: { label: "Rejected", variant: "muted" },
  cancelled: { label: "Cancelled", variant: "muted" },
};

const CONFIRMATION =
  "Installs this commit and restarts the Host and any linked legacy container after current work finishes. You can roll the Host back for 24 hours afterwards.";

/** How long a finished source upgrade stays visible here. */
const RECENT_MS = 24 * 60 * 60_000;

/**
 * Stable source upgrades, including those Builds requested. A request the full maintenance
 * grant approved says when it starts; Cancel stops it until it is running.
 */
export function SourceUpgradesCard({ client }: { client: InstallationClient | null }) {
  const status = useSourceUpgrades(client).data;
  const upgrades = (status?.upgrades ?? []).filter(
    (upgrade) =>
      ["pending", "approved", "running"].includes(upgrade.status) ||
      canRetryUpgradeWait(status, upgrade) ||
      Date.now() - Date.parse(upgrade.createdAt) < RECENT_MS,
  );
  if (!client || upgrades.length === 0) return null;
  return (
    <View style={[styles.cardBody, settingsStyles.rowBorder]} testID="source-upgrades-card">
      <Text style={settingsStyles.rowTitle}>Source upgrades</Text>
      {upgrades.map((upgrade) => (
        <SourceUpgradeRow
          key={`${upgrade.id}:${upgrade.revision}`}
          client={client}
          upgrade={upgrade}
          canRetry={canRetryUpgradeWait(status, upgrade)}
          canCancelInstall={canCancelInstall(status, upgrade)}
        />
      ))}
    </View>
  );
}

function SourceUpgradeRow({
  client,
  upgrade,
  canRetry,
  canCancelInstall: cancelsInstall,
}: {
  client: InstallationClient;
  upgrade: SourceUpgrade;
  canRetry: boolean;
  /** The coordinator ends an install under way at any step; see `canCancelInstall`. */
  canCancelInstall: boolean;
}) {
  const controlSize = useVortonTouch() ? "md" : "sm";
  const decide = useSourceUpgradeActions(client);
  const approve = useCallback(async () => {
    const confirmed = await confirmDialog({
      title: `Install ${upgrade.sourceCommit.slice(0, 12)}?`,
      message: CONFIRMATION,
      confirmLabel: "Install",
      destructive: true,
    });
    if (confirmed) decide.mutate({ upgrade, decision: "approve-after-work" });
  }, [decide, upgrade]);
  const pressApprove = useCallback(() => void approve(), [approve]);
  const reject = useCallback(
    () => decide.mutate({ upgrade, decision: "reject" }),
    [decide, upgrade],
  );
  const cancel = useCallback(
    () => decide.mutate({ upgrade, decision: "cancel" }),
    [decide, upgrade],
  );
  const retry = useCallback(
    () => decide.mutate({ upgrade, decision: "retry-wait" }),
    [decide, upgrade],
  );
  const paused = upgrade.status === "running" && upgrade.safeWait;
  const pending = upgrade.status === "pending";
  // Cancel install covers an approved request too, and replaces Cancel remaining steps.
  const canCancel = pending || (upgrade.status === "approved" && !cancelsInstall);
  return (
    <View style={styles.row}>
      <View style={styles.header}>
        <Text style={styles.key} selectable>
          {upgrade.rollbackOf ? "Roll back to " : ""}
          {upgrade.sourceCommit.slice(0, 12)}
        </Text>
        <StatusBadge
          label={STATUS[upgrade.status].label}
          variant={STATUS[upgrade.status].variant}
        />
      </View>
      <Text style={styles.text}>
        {upgrade.reason} Requested by {upgrade.requestedBy}.
      </Text>
      <Text style={styles.text}>{upgrade.detail}</Text>
      {paused ? (
        <Text style={styles.text}>
          {upgrade.steps.find((step) => step.status === "running")?.detail}
        </Text>
      ) : null}
      {pending || canCancel || paused || canRetry || cancelsInstall ? (
        <View style={styles.actions}>
          {pending ? (
            <Button
              size={controlSize}
              onPress={pressApprove}
              loading={decide.isPending}
              disabled={decide.isPending}
              testID="source-upgrade-approve"
            >
              Install
            </Button>
          ) : null}
          {pending ? (
            <Button
              variant="outline"
              size={controlSize}
              onPress={reject}
              disabled={decide.isPending}
              testID="source-upgrade-reject"
            >
              Reject
            </Button>
          ) : null}
          <StopActions
            upgrade={upgrade}
            decide={decide}
            size={controlSize}
            cancelsInstall={cancelsInstall}
          />
          {canRetry ? (
            <Button size={controlSize} onPress={retry} disabled={decide.isPending}>
              Retry
            </Button>
          ) : null}
          {canCancel ? (
            <Button
              variant="outline"
              size={controlSize}
              onPress={cancel}
              disabled={decide.isPending}
              testID="source-upgrade-cancel"
            >
              Cancel
            </Button>
          ) : null}
        </View>
      ) : null}
      {decide.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {toErrorMessage(decide.error)}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * The ways to stop an upgrade under way: Defer legacy container update at a Dev wait, and one cancel button. That is
 * Cancel install where the coordinator supports it, otherwise Cancel remaining steps at a wait.
 */
function StopActions({
  upgrade,
  decide,
  size,
  cancelsInstall,
}: {
  upgrade: SourceUpgrade;
  decide: ReturnType<typeof useSourceUpgradeActions>;
  size: "sm" | "md";
  cancelsInstall: boolean;
}) {
  const stop = useCallback(
    async (decision: "cancel-remaining" | "defer-dev") => {
      if (await confirmWaitAction(decision)) decide.mutate({ upgrade, decision });
    },
    [decide, upgrade],
  );
  const stopRemaining = useCallback(() => void stop("cancel-remaining"), [stop]);
  const deferDev = useCallback(() => void stop("defer-dev"), [stop]);
  const cancelInstall = useCallback(async () => {
    if (await confirmCancelInstall()) decide.mutate({ upgrade, decision: "cancel-running" });
  }, [decide, upgrade]);
  const pressCancelInstall = useCallback(() => void cancelInstall(), [cancelInstall]);
  const paused = upgrade.status === "running" ? upgrade.safeWait : undefined;
  return (
    <>
      {paused?.step === "dev" ? (
        <Button variant="outline" size={size} onPress={deferDev} disabled={decide.isPending}>
          Defer legacy container update
        </Button>
      ) : null}
      {paused && !cancelsInstall ? (
        <Button variant="outline" size={size} onPress={stopRemaining} disabled={decide.isPending}>
          Cancel remaining steps
        </Button>
      ) : null}
      {cancelsInstall ? (
        <Button
          variant="outline"
          size={size}
          onPress={pressCancelInstall}
          disabled={decide.isPending}
          testID="source-upgrade-cancel-install"
        >
          Cancel install
        </Button>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  cardBody: { padding: theme.spacing[4], gap: theme.spacing[3] },
  header: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  row: { gap: theme.spacing[1] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  key: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  text: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.base },
}));
