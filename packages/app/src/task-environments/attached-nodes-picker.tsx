import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Check, Server } from "lucide-react-native";
import type { HostTelemetry, NodeSummary } from "@getpaseo/protocol/nodes";
import { ProfileSelectorTile } from "@/agent-profiles/profile-selector-tile";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { setKnownNodes } from "./attached-nodes-store";

const ThemedNodeIcon = withUnistyles(Server, (theme) => ({
  size: theme.iconSize.sm,
  color: theme.colors.foreground,
}));

const ThemedMutedNodeIcon = withUnistyles(Server, (theme) => ({
  size: theme.iconSize.sm,
  color: theme.colors.foregroundMuted,
}));

const ThemedSelectedCheck = withUnistyles(Check, (theme) => ({
  size: 13,
  strokeWidth: 2.75,
  color: theme.colors.accentForeground,
}));

/** Formats RAM free, disk free, and 1-minute CPU load consistently for Host and remote nodes. */
export function formatResourceTelemetry(input: {
  availableMemoryMiB: number;
  diskFreeBytes: number;
  load1: number;
}): string {
  const ramGiB = Math.max(0, Math.round(input.availableMemoryMiB / 1024));
  const diskGiB = Math.max(0, Math.round(input.diskFreeBytes / 1024 ** 3));
  const load = Number.isFinite(input.load1) ? input.load1.toFixed(1) : "0.0";
  return `${ramGiB}G RAM · ${diskGiB}G disk · load ${load}`;
}

export function formatNodeSubtitle(node: NodeSummary): string {
  if (node.status === "online") {
    if (node.telemetry) {
      return formatResourceTelemetry(node.telemetry);
    }
    return "Online";
  }
  const statusLabel = node.status
    ? node.status.charAt(0).toUpperCase() + node.status.slice(1)
    : "Offline";
  if (node.telemetry) {
    return `${statusLabel} · ${formatResourceTelemetry(node.telemetry)}`;
  }
  return statusLabel;
}

/**
 * Right-edge controls shared identically by Host and every remote Node tile:
 * - Exclusive text-only `Primary` pill button (shown on selected cards, lit on the one active Primary)
 * - Large stylized circular check badge (filled accent when selected, subtle empty ring when unselected)
 */
export function WorkerTileControls({
  selected,
  isPrimary,
  onMakePrimary,
  primaryDisabled,
  primaryTestID,
  checkTestID,
}: {
  selected: boolean;
  isPrimary: boolean;
  onMakePrimary?: () => void;
  primaryDisabled?: boolean;
  primaryTestID?: string;
  checkTestID?: string;
}) {
  const primaryAccessibilityState = useMemo(
    () => ({ selected: isPrimary, disabled: Boolean(primaryDisabled) }),
    [isPrimary, primaryDisabled],
  );
  return (
    <View style={styles.controlsRow}>
      {selected && onMakePrimary ? (
        <View style={styles.interactiveButton}>
          <PressHighlight
            disabled={primaryDisabled}
            onPress={onMakePrimary}
            accessibilityRole="button"
            accessibilityLabel={isPrimary ? "Primary node" : "Make primary node"}
            accessibilityState={primaryAccessibilityState}
            style={[
              styles.primaryPill,
              isPrimary ? styles.primaryPillActive : styles.primaryPillInactive,
            ]}
            testID={primaryTestID}
          >
            <Text
              style={[
                styles.primaryText,
                isPrimary ? styles.primaryTextActive : styles.primaryTextInactive,
              ]}
              numberOfLines={1}
            >
              Primary
            </Text>
          </PressHighlight>
        </View>
      ) : null}
      <View
        style={[styles.checkBadge, selected ? styles.checkBadgeSelected : styles.checkBadgeEmpty]}
        testID={checkTestID}
        accessibilityElementsHidden
      >
        {selected ? <ThemedSelectedCheck /> : null}
      </View>
    </View>
  );
}

export function useExecutionNodesSnapshot(serverId: string | null): {
  nodes: NodeSummary[];
  hostTelemetry: HostTelemetry | null;
} {
  const client = useHostRuntimeClient(serverId ?? "");
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [hostTelemetry, setHostTelemetry] = useState<HostTelemetry | null>(null);

  useEffect(() => {
    if (!client || !serverId) {
      setNodes([]);
      setHostTelemetry(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        if (typeof client.listNodesSnapshot === "function") {
          const snap = await client.listNodesSnapshot();
          if (!cancelled) {
            setNodes(snap.nodes);
            setHostTelemetry(snap.hostTelemetry ?? null);
            setKnownNodes(
              serverId,
              snap.nodes.map((node) => node.nodeId),
            );
          }
          return;
        }
        const list = await client.listNodes();
        if (!cancelled) {
          setNodes(list);
          setHostTelemetry(null);
          setKnownNodes(
            serverId,
            list.map((node) => node.nodeId),
          );
        }
      } catch {
        if (!cancelled) {
          setNodes([]);
          setHostTelemetry(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, serverId]);

  return { nodes, hostTelemetry };
}

export function RemoteNodeTile({
  node,
  selected,
  isPrimary,
  busy,
  onToggle,
  onMakePrimary,
}: {
  node: NodeSummary;
  selected: boolean;
  isPrimary: boolean;
  busy?: boolean;
  onToggle: (nodeId: string) => void;
  onMakePrimary: (nodeId: string) => void;
}) {
  const isOffline = node.status !== "online";
  const handleToggle = useCallback(() => onToggle(node.nodeId), [onToggle, node.nodeId]);
  const handleMakePrimary = useCallback(
    () => onMakePrimary(node.nodeId),
    [onMakePrimary, node.nodeId],
  );
  const leading = useMemo(
    () => (isOffline ? <ThemedMutedNodeIcon /> : <ThemedNodeIcon />),
    [isOffline],
  );
  const subtitle = useMemo(() => formatNodeSubtitle(node), [node]);
  const trailing = useMemo(
    () => (
      <WorkerTileControls
        selected={selected}
        isPrimary={isPrimary}
        onMakePrimary={handleMakePrimary}
        primaryDisabled={busy}
        primaryTestID={`preset-node-primary-${node.nodeId}`}
        checkTestID={selected ? `preset-node-check-${node.nodeId}` : undefined}
      />
    ),
    [selected, isPrimary, handleMakePrimary, busy, node.nodeId],
  );

  return (
    <ProfileSelectorTile
      label={node.label}
      subtitle={subtitle}
      leading={leading}
      trailing={trailing}
      selected={selected}
      onPress={handleToggle}
      style={isOffline ? styles.offlineTile : undefined}
      testID={`preset-node-${node.nodeId}`}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  controlsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    pointerEvents: "box-none",
  },
  interactiveButton: {
    pointerEvents: "auto",
  },
  primaryPill: {
    height: 24,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryPillActive: {
    backgroundColor: theme.colors.accent,
    borderColor: theme.colors.accent,
  },
  primaryPillInactive: {
    backgroundColor: theme.colors.surface2,
    borderColor: theme.colors.border,
  },
  primaryText: {
    fontSize: theme.fontSize.code,
    fontWeight: theme.fontWeight.semibold,
  },
  primaryTextActive: {
    color: theme.colors.accentForeground,
  },
  primaryTextInactive: {
    color: theme.colors.foregroundMuted,
  },
  checkBadge: {
    width: 22,
    height: 22,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    pointerEvents: "none",
  },
  checkBadgeSelected: {
    backgroundColor: theme.colors.accent,
  },
  checkBadgeEmpty: {
    borderWidth: 1.5,
    borderColor: theme.colors.border,
    backgroundColor: "transparent",
  },
  // Offline nodes remain selected by default but appear unmistakably visually disabled.
  offlineTile: {
    opacity: 0.52,
  },
}));
