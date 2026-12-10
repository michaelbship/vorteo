import { useCallback } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { router } from "expo-router";
import type { AccountOrderRowStatus, AccountOrderStatus } from "@getpaseo/protocol/account-order";
import { accountOrderLines } from "./account-order-lines";
import { Button } from "@/components/ui/button";
import { buildSettingsSectionRoute } from "@/utils/host-routes";
import type { QuotaAccount } from "./global-quota";
import { formatResetMoment } from "./reset-time";

/**
 * The account order as the host's move rule sees it, at the top of the Quotas panel. Read-only:
 * the order is edited in Settings > Accounts, where the account picker takes it from too.
 */
export function AccountOrderCard({
  status,
  accounts,
}: {
  status: AccountOrderStatus;
  accounts: readonly QuotaAccount[];
}) {
  const nameOf = useCallback(
    (row: AccountOrderRowStatus | undefined) =>
      accounts.find((account) => account.providerId === row?.providerId)?.name ??
      row?.providerId ??
      row?.account ??
      "",
    [accounts],
  );
  const openSettings = useCallback(() => router.push(buildSettingsSectionRoute("accounts")), []);
  // KNOWN-LIMITATION(account-order-card-older-daemon): a daemon without the status read shows no
  // card, and the app no longer estimates now and next itself; accepted because the order the
  // estimate used is retired and a guess could disagree with real moves; to close: none needed
  // once every daemon reports the status read.
  if (status.rows.length === 0) return null;
  const lines = accountOrderLines(status, nameOf);
  return (
    <View style={styles.card} testID="account-order-card">
      <View style={styles.headerRow}>
        <Text style={styles.title}>Account order</Text>
        <Text style={styles.state} testID="account-order-state">
          {status.enabled ? "Moving in order" : "Off"}
        </Text>
      </View>
      <Text style={styles.nowLine} numberOfLines={1} testID="account-order-threads-on">
        {lines.threadsOn}
      </Text>
      <Text style={styles.nextLine} numberOfLines={1} testID="account-order-now">
        {lines.firstWithRoom}
      </Text>
      <Text style={styles.nextLine} numberOfLines={2} testID="account-order-next">
        {lines.nextWithRoom}
      </Text>
      {/* KNOWN-LIMITATION(account-order-no-move-back): threads never move back up the order after
          the earlier account recovers; accepted because a move back would spend that account's
          fresh room behind the owner's back and could bounce threads; to close: an owner-chosen
          "move back" control on the moved thread. */}
      {lines.stays ? (
        <Text style={styles.hint} numberOfLines={2} testID="account-order-stays">
          {lines.stays}
        </Text>
      ) : null}
      {status.model ? (
        <Text style={styles.hint} numberOfLines={1}>{`Judged for ${status.model}`}</Text>
      ) : null}
      <View style={styles.rows}>
        {status.rows.map((row, index) => (
          <StatusRow
            key={row.account}
            row={row}
            name={nameOf(row)}
            place={index}
            remaining={accounts.find((account) => account.providerId === row.providerId)?.remaining}
            marker={rowMarker(row, status)}
            model={status.model}
          />
        ))}
      </View>
      <Button
        size="sm"
        variant="ghost"
        onPress={openSettings}
        accessibilityLabel="Change the order in Settings, Accounts"
        testID="account-order-open-settings"
      >
        Change the order in Settings › Accounts
      </Button>
    </View>
  );
}

function rowMarker(row: AccountOrderRowStatus, status: AccountOrderStatus): "now" | "next" | null {
  if (row.account === status.now) return "now";
  if (row.account === status.next) return "next";
  return null;
}

/** The move rule's reason for a row, in the owner's words. */
export function reasonText(
  row: AccountOrderRowStatus,
  model: string | null,
  remaining: number | null | undefined,
): string {
  const reset = formatResetMoment(row.resetsAt);
  switch (row.reason) {
    case "room":
      return remaining == null ? "Has room" : `${Math.round(remaining)}% left`;
    case "low":
      return `${Math.round(row.remainingPct ?? 1)}% left: threads move off it`;
    case "out":
      return reset ? `Out until ${reset}` : "Out";
    case "resets-soon":
      return reset
        ? `Resets ${reset}, within 15 minutes: threads wait for it`
        : "Resets within 15 minutes: threads wait for it";
    case "unmeasured":
      return "No current reading: not moved to automatically";
    case "model":
      return model ? `Does not offer ${model}` : "No model to judge";
    case "route":
      return "Not a measured Pro or Max plan with extra usage off";
    case "not-ready":
      return "Signed out or unavailable";
    case "unsupported":
      return "Can't move: only direct Claude sign-ins move for now";
    case "missing":
      return "Not on this host";
    default:
      return "Not eligible";
  }
}

function StatusRow({
  row,
  name,
  place,
  remaining,
  marker,
  model,
}: {
  row: AccountOrderRowStatus;
  name: string;
  place: number;
  remaining: number | null | undefined;
  marker: "now" | "next" | null;
  model: string | null;
}) {
  const id = row.providerId ?? row.account;
  const dim = !row.movable;
  const warn = row.reason === "out" || row.reason === "low";
  return (
    <View style={styles.row} testID={`account-order-row-${id}`}>
      <Text style={styles.position}>{place + 1}</Text>
      <View style={styles.rowText}>
        <View style={styles.nameRow}>
          <Text style={[styles.name, dim && styles.dim]} numberOfLines={1}>
            {name}
          </Text>
          {marker ? (
            <Text
              style={[styles.marker, marker === "now" && styles.markerNow]}
              testID={`account-order-marker-${id}`}
            >
              {marker === "now" ? "First" : "Next"}
            </Text>
          ) : null}
          {row.threads > 0 ? (
            <Text
              style={styles.threads}
              accessibilityLabel={`${row.threads} ${row.threads === 1 ? "thread" : "threads"}`}
            >
              {`● ${row.threads}`}
            </Text>
          ) : null}
        </View>
        <Text
          style={[styles.detail, warn && styles.danger]}
          numberOfLines={2}
          testID={`account-order-reason-${id}`}
        >
          {reasonText(row, model, remaining)}
          {row.heldOff > 0 ? ` · ${row.heldOff} held off until its reset` : ""}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    marginHorizontal: theme.spacing[3],
    marginBottom: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.divider,
    backgroundColor: theme.colors.surface1,
    gap: theme.spacing[1],
  },
  headerRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  title: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  state: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm - 2 },
  hint: { color: theme.colors.foregroundExtraMuted, fontSize: theme.fontSize.sm - 2 },
  nowLine: { color: theme.colors.foreground, fontSize: theme.fontSize.sm - 1 },
  nextLine: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm - 1 },
  rows: { gap: theme.spacing[1], paddingTop: theme.spacing[1] },
  row: { flexDirection: "row", alignItems: "flex-start", gap: theme.spacing[1], minWidth: 0 },
  position: {
    width: 14,
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm - 1,
    fontVariant: ["tabular-nums"],
  },
  rowText: { flex: 1, minWidth: 0 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1], minWidth: 0 },
  name: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm - 1,
  },
  dim: { color: theme.colors.foregroundMuted },
  detail: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm - 2 },
  marker: {
    flexShrink: 0,
    paddingHorizontal: 4,
    borderRadius: 3,
    overflow: "hidden",
    color: theme.colors.foregroundMuted,
    backgroundColor: theme.colors.surface3,
    fontSize: 10,
    textTransform: "uppercase",
  },
  markerNow: { color: theme.colors.surface1, backgroundColor: theme.colors.foreground },
  threads: {
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm - 2,
    fontVariant: ["tabular-nums"],
  },
  danger: { color: theme.colors.destructive },
}));
