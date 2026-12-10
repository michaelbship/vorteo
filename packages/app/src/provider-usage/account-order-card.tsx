import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { AccountOrder, AccountOrderAfterLastChoice } from "@getpaseo/protocol/account-order";
import { installationProviderReference } from "@getpaseo/protocol/installation-settings";
import type { ProviderOverride } from "@getpaseo/protocol/provider-config";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import {
  addRef,
  draftFromOrder,
  endOfOrderText,
  isGatewayProvider,
  moveRef,
  orderCandidates,
  orderFromDraft,
  orderView,
  removeRef,
  sameDraft,
  type OrderCandidate,
  type OrderDraft,
  type OrderRowView,
} from "./account-order-draft";
import type { QuotaAccount } from "./global-quota";
import { formatResetMoment } from "./reset-time";
import { useAccountOrder, type AccountOrderReading } from "./use-account-order";

/** The order card at the top of the Quotas panel, on hosts that keep an account order. */
export function AccountOrderSection({
  serverId,
  accounts,
}: {
  serverId: string | null;
  accounts: readonly QuotaAccount[];
}) {
  const order = useAccountOrder(serverId);
  const { config } = useDaemonConfig(order.supported ? serverId : null);
  const candidates = useMemo(() => {
    const providers = config?.providers ?? {};
    const gateways = Object.entries(providers as Record<string, ProviderOverride>)
      .filter(([id, entry]) => isGatewayProvider(id) && !entry.removed && entry.enabled !== false)
      .map(([id, entry]) => ({ providerId: id, name: entry.label ?? id }));
    return orderCandidates({
      accounts,
      gateways,
      refOf: (providerId) => installationProviderReference(providerId, providers),
    });
  }, [accounts, config?.providers]);
  if (!order.supported) return null;
  if (!order.reading) {
    return order.loadError ? (
      <Text style={styles.error} testID="account-order-error">
        {`Account order unavailable: ${order.loadError}`}
      </Text>
    ) : null;
  }
  return (
    <AccountOrderPanel
      key={String(order.reading.revision)}
      reading={order.reading}
      candidates={candidates}
      saving={order.saving}
      saveError={order.saveError}
      onSave={order.save}
    />
  );
}

export function AccountOrderPanel({
  reading,
  candidates,
  saving,
  saveError,
  onSave,
}: {
  reading: AccountOrderReading;
  candidates: readonly OrderCandidate[];
  saving: boolean;
  saveError: string | null;
  onSave: (order: AccountOrder | null) => Promise<boolean>;
}) {
  const stored = useMemo(() => draftFromOrder(reading.order, candidates), [reading, candidates]);
  const [draft, setDraft] = useState<OrderDraft>(stored);
  const [invalid, setInvalid] = useState<string | null>(null);
  const view = useMemo(() => orderView(draft, candidates), [draft, candidates]);
  // An unsaved seed counts as a change, so the owner can save the order the panel suggests.
  const dirty =
    reading.order === null ? draft.enabled || !sameDraft(draft, stored) : !sameDraft(draft, stored);
  const edit = useCallback((change: (current: OrderDraft) => OrderDraft) => {
    setInvalid(null);
    setDraft(change);
  }, []);
  const save = useCallback(async () => {
    try {
      await onSave(orderFromDraft(draft));
    } catch (error) {
      setInvalid(error instanceof Error ? error.message : String(error));
    }
  }, [draft, onSave]);
  const discard = useCallback(() => edit(() => stored), [edit, stored]);
  const toggle = useCallback(
    (value: "on" | "off") => edit((current) => ({ ...current, enabled: value === "on" })),
    [edit],
  );
  const move = useCallback(
    (ref: string, delta: -1 | 1) => edit((current) => moveRef(current, ref, delta)),
    [edit],
  );
  const remove = useCallback((ref: string) => edit((current) => removeRef(current, ref)), [edit]);
  const add = useCallback((ref: string) => edit((current) => addRef(current, ref)), [edit]);
  const setAfterLast = useCallback(
    (afterLast: AccountOrderAfterLastChoice) => edit((current) => ({ ...current, afterLast })),
    [edit],
  );
  if (reading.problem) {
    return (
      <View style={styles.card} testID="account-order-card">
        <Text style={styles.title}>Account order</Text>
        <Text style={styles.error} testID="account-order-problem">
          {`${reading.problem} No thread moves until it is fixed.`}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.card} testID="account-order-card">
      <View style={styles.headerRow}>
        <Text style={styles.title}>Account order</Text>
        <SegmentedControl
          size="sm"
          options={ENABLED_OPTIONS}
          value={draft.enabled ? "on" : "off"}
          onValueChange={toggle}
          accessibilityLabel="Move to the next account, in this order"
          testID="account-order-enabled"
        />
      </View>
      <Text style={styles.hint}>
        {draft.enabled
          ? "Between turns, a thread moves down this list when its account has 1% or less left."
          : "Off: threads stay on their account. The order is kept."}
      </Text>
      <NowAndNext view={view} afterLast={draft.afterLast} />
      <View style={styles.rows}>
        {view.rows.map((row) => (
          <OrderRow
            key={row.ref}
            row={row}
            last={row.position === view.rows.length - 1}
            onMove={move}
            onRemove={remove}
          />
        ))}
        {view.rows.length === 0 ? (
          <Text style={styles.hint}>No accounts in the order. Threads stay where they are.</Text>
        ) : null}
      </View>
      {view.outside.length ? (
        <View style={styles.rows} testID="account-order-outside">
          <Text style={styles.section}>Not in the order: threads on these stay put</Text>
          {view.outside.map((candidate) => (
            <OutsideRow key={candidate.ref} candidate={candidate} onAdd={add} />
          ))}
        </View>
      ) : null}
      <View style={styles.rows} testID="account-order-after-last">
        <Text style={styles.section}>When every account is out</Text>
        <SegmentedControl
          size="sm"
          options={AFTER_LAST_OPTIONS}
          value={draft.afterLast}
          onValueChange={setAfterLast}
          accessibilityLabel="When every account is out"
          testID="account-order-after-last-choice"
        />
      </View>
      {invalid || saveError ? (
        <Text style={styles.error} testID="account-order-save-error">
          {invalid ?? saveError}
        </Text>
      ) : null}
      {dirty ? (
        <View style={styles.actions}>
          <Button
            size="sm"
            variant="ghost"
            onPress={discard}
            disabled={saving}
            testID="account-order-discard"
          >
            Discard
          </Button>
          <Button
            size="sm"
            variant="default"
            onPress={save}
            loading={saving}
            testID="account-order-save"
          >
            Save order
          </Button>
        </View>
      ) : null}
    </View>
  );
}

function NowAndNext({
  view,
  afterLast,
}: {
  view: ReturnType<typeof orderView>;
  afterLast: AccountOrderAfterLastChoice;
}) {
  const end = `End of order: ${endOfOrderText(afterLast).toLowerCase()}`;
  return (
    <View style={styles.nowNext} testID="account-order-now-next">
      <Text style={styles.nowLine} numberOfLines={1} testID="account-order-now">
        {view.now
          ? `Now: ${view.now.candidate?.name ?? view.now.ref}`
          : "Now: no account in the order has room"}
      </Text>
      <Text style={styles.nextLine} numberOfLines={2} testID="account-order-next">
        {view.next ? `Next: ${view.next.candidate?.name ?? view.next.ref}` : end}
      </Text>
    </View>
  );
}

function capacityText(candidate: OrderCandidate | null): string {
  const quota = candidate?.quota;
  if (!candidate) return "Not on this host";
  if (candidate.kind === "gateway") return "Gateway · unknown capacity";
  if (!quota || quota.remaining === null || quota.disconnected || quota.failing)
    return "No current reading";
  return `${Math.round(quota.remaining)}% left`;
}

function roomText(row: OrderRowView): string {
  if (row.room === "missing") return "Not on this host";
  if (row.room === "out") {
    const moment = formatResetMoment(row.resetsAt);
    return moment ? `Out until ${moment}` : "Out";
  }
  if (row.candidate?.kind === "gateway")
    return "Gateway · unknown capacity · never moved to automatically";
  return capacityText(row.candidate);
}

function OrderRow({
  row,
  last,
  onMove,
  onRemove,
}: {
  row: OrderRowView;
  last: boolean;
  onMove: (ref: string, delta: -1 | 1) => void;
  onRemove: (ref: string) => void;
}) {
  const name = row.candidate?.name ?? row.ref;
  const id = row.candidate?.providerId ?? row.ref;
  const up = useCallback(() => onMove(row.ref, -1), [onMove, row.ref]);
  const down = useCallback(() => onMove(row.ref, 1), [onMove, row.ref]);
  const remove = useCallback(() => onRemove(row.ref), [onRemove, row.ref]);
  return (
    <View style={styles.row} testID={`account-order-row-${id}`}>
      <Text style={styles.position}>{row.position + 1}</Text>
      <View style={styles.rowText}>
        <View style={styles.nameRow}>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
          {row.marker ? (
            <Text
              style={[styles.marker, row.marker === "now" && styles.markerNow]}
              testID={`account-order-marker-${id}`}
            >
              {row.marker === "now" ? "Now" : "Next"}
            </Text>
          ) : null}
        </View>
        <Text style={[styles.detail, row.room === "out" && styles.danger]} numberOfLines={2}>
          {roomText(row)}
        </Text>
      </View>
      <SmallAction
        label="↑"
        accessibilityLabel={`Move ${name} up`}
        disabled={row.position === 0}
        onPress={up}
        testID={`account-order-up-${id}`}
      />
      <SmallAction
        label="↓"
        accessibilityLabel={`Move ${name} down`}
        disabled={last}
        onPress={down}
        testID={`account-order-down-${id}`}
      />
      <SmallAction
        label="✕"
        accessibilityLabel={`Take ${name} out of the order`}
        onPress={remove}
        testID={`account-order-remove-${id}`}
      />
    </View>
  );
}

const ENABLED_OPTIONS = [
  { value: "off" as const, label: "Off", testID: "account-order-enabled-off" },
  { value: "on" as const, label: "Move in order", testID: "account-order-enabled-on" },
];

const AFTER_LAST_OPTIONS = [
  {
    value: "wait" as const,
    label: "Wait for a reset",
    testID: "account-order-after-last-wait",
  },
  {
    value: "ask" as const,
    label: "Ask me",
    testID: "account-order-after-last-ask",
  },
];

function OutsideRow({
  candidate,
  onAdd,
}: {
  candidate: OrderCandidate;
  onAdd: (ref: string) => void;
}) {
  const add = useCallback(() => onAdd(candidate.ref), [onAdd, candidate.ref]);
  return (
    <View style={styles.row} testID={`account-order-outside-${candidate.providerId}`}>
      <View style={styles.rowText}>
        <Text style={styles.name} numberOfLines={1}>
          {candidate.name}
        </Text>
        <Text style={styles.detail} numberOfLines={1}>
          {capacityText(candidate)}
        </Text>
      </View>
      <SmallAction
        label="Add"
        accessibilityLabel={`Add ${candidate.name} to the order`}
        onPress={add}
        testID={`account-order-add-${candidate.providerId}`}
      />
    </View>
  );
}

function SmallAction({
  label,
  accessibilityLabel,
  disabled = false,
  onPress,
  testID,
}: {
  label: string;
  accessibilityLabel: string;
  disabled?: boolean;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
    >
      {label}
    </Button>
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
    gap: theme.spacing[2],
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  title: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  hint: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm - 2,
  },
  nowNext: { gap: 2 },
  nowLine: { color: theme.colors.foreground, fontSize: theme.fontSize.sm - 1 },
  nextLine: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm - 1,
  },
  rows: { gap: theme.spacing[1] },
  section: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: 10,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minWidth: 0,
  },
  position: {
    width: 14,
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm - 1,
    fontVariant: ["tabular-nums"],
  },
  rowText: { flex: 1, minWidth: 0 },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minWidth: 0,
  },
  name: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm - 1,
  },
  detail: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm - 2,
  },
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
  markerNow: {
    color: theme.colors.surface1,
    backgroundColor: theme.colors.foreground,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[1],
  },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm - 2 },
  danger: { color: theme.colors.destructive },
}));
