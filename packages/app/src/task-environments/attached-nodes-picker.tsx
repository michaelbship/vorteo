import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { NodeSummary } from "@getpaseo/protocol/nodes";
import { Button } from "@/components/ui/button";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import {
  setPrimaryNode,
  toggleAttachedNode,
  useAttachedNodesSelection,
} from "./attached-nodes-store";

function AttachedNodeRow({
  serverId,
  node,
  attached,
  isPrimary,
}: {
  serverId: string;
  node: NodeSummary;
  attached: boolean;
  isPrimary: boolean;
}) {
  const handleToggle = useCallback(() => {
    toggleAttachedNode(serverId, node.nodeId);
  }, [serverId, node.nodeId]);

  const handlePrimary = useCallback(() => {
    setPrimaryNode(serverId, isPrimary ? null : node.nodeId);
  }, [serverId, node.nodeId, isPrimary]);

  const subtitle = node.telemetry
    ? `${node.status} · ${Math.round(node.telemetry.availableMemoryMiB / 1024)}G free`
    : node.status;

  return (
    <View style={styles.row} testID={`preset-node-${node.nodeId}`}>
      <Button
        variant={attached ? "secondary" : "ghost"}
        size="sm"
        onPress={handleToggle}
        style={styles.toggleButton}
        testID={`preset-node-toggle-${node.nodeId}`}
      >
        {`${attached ? "☑" : "☐"} ${node.label} (${subtitle})`}
      </Button>
      {attached ? (
        <Button
          variant={isPrimary ? "default" : "outline"}
          size="sm"
          onPress={handlePrimary}
          testID={`preset-node-primary-${node.nodeId}`}
        >
          {isPrimary ? "Primary" : "Burst"}
        </Button>
      ) : null}
    </View>
  );
}

export function AttachedNodesPicker({ serverId }: { serverId: string | null }) {
  const client = useHostRuntimeClient(serverId ?? "");
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const selection = useAttachedNodesSelection(serverId);

  useEffect(() => {
    if (!client || !serverId) {
      setNodes([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const list = await client.listNodes();
        if (!cancelled) setNodes(list);
      } catch {
        if (!cancelled) setNodes([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, serverId]);

  if (!serverId || nodes.length === 0) return null;

  return (
    <View style={styles.container} testID="preset-attached-nodes">
      <Text style={styles.heading}>Attached execution nodes</Text>
      {nodes.map((node) => (
        <AttachedNodeRow
          key={node.nodeId}
          serverId={serverId}
          node={node}
          attached={selection.attachedNodeIds.includes(node.nodeId)}
          isPrimary={selection.primaryNodeId === node.nodeId}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    marginTop: theme.spacing[2],
    paddingTop: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    gap: theme.spacing[1],
  },
  heading: {
    fontSize: theme.fontSize.code,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: theme.spacing[2],
    marginBottom: 2,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[1],
  },
  toggleButton: {
    flex: 1,
    justifyContent: "flex-start",
  },
}));
