import { ProviderReconnectControl } from "@/provider-usage/reconnect-control";
import { useMemo, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { formatProviderUsageSummary } from "@/provider-usage/compact-summary";
import { clampPct, formatPct } from "@/provider-usage/format";
import { quotaReading, resetDescription, withModelNote } from "@/provider-usage/quota-reading";
import type { ProviderUsageView } from "@/provider-usage/types";
import { ProviderResetControl } from "@/provider-usage/reset-control";
import { providerConnectionAction } from "@/provider-usage/connection-action";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useDaemonConfig } from "@/hooks/use-daemon-config";

export function PresetUsageRail({
  view,
  now,
  localStatus,
  serverId,
  providerId,
  name,
  showConnectionActions = true,
  showResetControl,
  model,
}: {
  view: ProviderUsageView;
  now: number;
  localStatus?: string;
  serverId: string | null;
  providerId: string;
  name: string;
  showConnectionActions?: boolean;
  showResetControl?: boolean;
  /** The profile's model, so its own limit (Claude's "Weekly · Fable") is what the rail shows. */
  model?: string | null;
}) {
  const reading = quotaReading(view, providerId, now, { model });
  const { window, usage, statusLabel } = reading;
  const { config } = useDaemonConfig(serverId);
  const { entries } = useProvidersSnapshot(serverId);
  const connectionAction = providerConnectionAction({
    providerId,
    providers: config?.providers,
    usage,
    snapshot: entries?.find((entry) => entry.provider === providerId),
  });
  const critical = Boolean(window && window.remainingPct < 5);
  const showStatusBelow = Boolean(window && statusLabel);
  const remaining = window?.remainingPct ?? 0;
  const fill = useMemo(
    () => [
      styles.fill,
      critical && styles.criticalFill,
      { width: `${clampPct(remaining)}%` as `${number}%` },
    ],
    [remaining, critical],
  );
  const meterValue = useMemo(() => ({ min: 0, max: 100, now: clampPct(remaining) }), [remaining]);
  if (localStatus) {
    return (
      <View style={styles.rail}>
        <Text style={styles.meta} numberOfLines={1}>
          {localStatus}
        </Text>
      </View>
    );
  }
  const reset = window ? resetDescription(usage, window, model) : null;
  const resetLabel = model?.trim() ? reset : withModelNote(reading, reset);
  const content = (
    <>
      {window ? (
        <>
          <Text style={[styles.remaining, critical && styles.critical]} numberOfLines={1}>
            {formatPct(window.remainingPct)} left
          </Text>
          <View
            style={[styles.track, critical && styles.criticalTrack]}
            accessibilityRole="progressbar"
            accessibilityLabel="Usage remaining"
            accessibilityValue={meterValue}
          >
            <View style={fill} />
          </View>
          {!showStatusBelow ? (
            <Text style={[styles.meta, critical && styles.critical]} numberOfLines={1}>
              {resetLabel}
            </Text>
          ) : null}
        </>
      ) : (
        <Text style={styles.meta} numberOfLines={1}>
          {formatProviderUsageSummary(usage, model) ?? statusLabel}
        </Text>
      )}
      <UsageControlSlot visible={showResetControl}>
        <UsageControls
          connectionAction={connectionAction}
          showConnectionActions={showConnectionActions}
          usage={usage}
          serverId={serverId}
          providerId={providerId}
          name={name}
        />
      </UsageControlSlot>
    </>
  );
  const rail = <View style={[styles.rail, styles.railVorton]}>{content}</View>;
  if (!showStatusBelow) return rail;
  return (
    <View style={styles.statusStack}>
      {rail}
      <Text style={[styles.status, critical && styles.critical]}>{statusLabel}</Text>
    </View>
  );
}
/**
 * The same reading as the rail, for a heading's corner: what is left with its meter, then when
 * it resets, on two right-aligned lines. It carries no reset or reconnect controls.
 */
export function PresetUsageCorner(props: {
  view: ProviderUsageView;
  now: number;
  localStatus?: string;
  providerId: string;
  model?: string | null;
}) {
  const { model } = props;
  const reading = quotaReading(props.view, props.providerId, props.now, { model });
  const { window } = reading;
  const critical = Boolean(window && window.remainingPct < 5);
  const remaining = window?.remainingPct ?? 0;
  const fill = useMemo(
    () => [
      styles.fill,
      critical && styles.criticalFill,
      { width: `${clampPct(remaining)}%` as `${number}%` },
    ],
    [remaining, critical],
  );
  const meterValue = useMemo(() => ({ min: 0, max: 100, now: clampPct(remaining) }), [remaining]);
  const line = cornerLine(props.localStatus, reading, model);
  return (
    <View style={styles.stacked}>
      {window && !props.localStatus ? (
        <View style={styles.stackedTop}>
          <Text style={[styles.remaining, critical && styles.critical]} numberOfLines={1}>
            {formatPct(window.remainingPct)} left
          </Text>
          <View
            style={[styles.track, critical && styles.criticalTrack]}
            accessibilityRole="progressbar"
            accessibilityLabel="Usage remaining"
            accessibilityValue={meterValue}
          >
            <View style={fill} />
          </View>
        </View>
      ) : null}
      <Text style={[styles.stackedMeta, critical && styles.critical]} numberOfLines={1}>
        {line}
      </Text>
    </View>
  );
}

/** The corner's second line: a local endpoint's status, a usage warning, or the reset time. */
function cornerLine(
  localStatus: string | undefined,
  reading: ReturnType<typeof quotaReading>,
  model: string | null | undefined,
): string | null | undefined {
  if (localStatus) return localStatus;
  const { window, usage, statusLabel } = reading;
  if (!window) return formatProviderUsageSummary(usage, model) ?? statusLabel;
  if (statusLabel) return statusLabel;
  const reset = resetDescription(usage, window, model);
  return model?.trim() ? reset : withModelNote(reading, reset);
}
function UsageControlSlot({ visible, children }: { visible?: boolean; children: ReactNode }) {
  if (visible === false) return null;
  return <View style={[styles.resets, styles.resetsVorton]}>{children}</View>;
}
function UsageControls({
  connectionAction,
  showConnectionActions,
  usage,
  serverId,
  providerId,
  name,
}: {
  connectionAction: ReturnType<typeof providerConnectionAction>;
  showConnectionActions: boolean;
  usage: Parameters<typeof providerConnectionAction>[0]["usage"];
  serverId: string | null;
  providerId: string;
  name: string;
}) {
  if (connectionAction) {
    if (!showConnectionActions) return null;
    return (
      <ProviderReconnectControl
        usage={usage}
        serverId={serverId}
        providerId={providerId}
        name={name}
      />
    );
  }
  return (
    <ProviderResetControl
      serverId={serverId}
      providerId={providerId}
      name={name}
      compact
      preloaded
    />
  );
}
const styles = StyleSheet.create((theme) => ({
  rail: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "nowrap",
    minWidth: 0,
    gap: theme.spacing[2],
    height: Math.ceil(theme.fontSize.base * 1.4),
  },
  railVorton: {
    height: "auto",
    minHeight: Math.ceil(theme.fontSize.base * 1.4),
  },
  stacked: { alignItems: "flex-end", minWidth: 0, gap: theme.spacing[1] },
  stackedTop: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  stackedMeta: {
    maxWidth: "100%",
    textAlign: "right",
    fontSize: theme.fontSize.sm,
    lineHeight: Math.ceil(theme.fontSize.sm * 1.4),
    color: theme.colors.foregroundMuted,
  },
  // Cached-usage warnings need the full row width, including when a reset badge is visible.
  statusStack: { minWidth: 0, gap: theme.spacing[1] },
  status: {
    fontSize: theme.fontSize.base,
    lineHeight: Math.ceil(theme.fontSize.base * 1.4),
    color: theme.colors.foregroundMuted,
  },
  remaining: {
    flexShrink: 0,
    fontSize: theme.fontSize.base,
    lineHeight: Math.ceil(theme.fontSize.base * 1.4),
    color: theme.colors.foreground,
  },
  critical: { color: theme.colors.destructive },
  criticalTrack: { backgroundColor: theme.colors.destructive, opacity: 0.45 },
  criticalFill: { backgroundColor: theme.colors.destructive },
  resets: {
    width: 88,
    height: Math.ceil(theme.fontSize.base * 1.4),
    flexShrink: 0,
    marginLeft: "auto",
    alignItems: "flex-end",
  },
  resetsVorton: { width: "auto", height: "auto", justifyContent: "center" },
  meta: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    lineHeight: Math.ceil(theme.fontSize.base * 1.4),
    color: theme.colors.foregroundMuted,
  },
  track: {
    width: 40,
    flexShrink: 1,
    height: 4,
    borderRadius: theme.borderRadius.full,
    overflow: "hidden",
    backgroundColor: theme.colors.surface3,
  },
  fill: { height: "100%", backgroundColor: theme.colors.accent },
}));
