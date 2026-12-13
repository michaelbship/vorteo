import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  NodeAuditEntry,
  NodeExecutionProfile,
  NodePairingOffer,
  NodeSummary,
} from "@getpaseo/protocol/nodes";
import { SettingsCard, SettingsGroup } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { EditingTextInput } from "@/components/ui/text-input";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";

interface AuditPanelState {
  verified: boolean;
  headSeq: number;
  entries: NodeAuditEntry[];
  error: string | null;
}

const PROFILES: readonly NodeExecutionProfile[] = [
  "full-user",
  "scoped-user",
  "multi-tenant-system",
];

function formatTelemetry(node: NodeSummary): string {
  const parts: string[] = [
    node.status.toUpperCase(),
    node.profile,
    `${node.os}/${node.arch}`,
    `v${node.version}`,
  ];
  if (node.telemetry) {
    const freeGiB = Math.round(node.telemetry.availableMemoryMiB / 1024);
    const totalGiB = Math.round(node.telemetry.totalMemoryMiB / 1024);
    parts.push(`${node.telemetry.cpuCores}c load ${node.telemetry.load1.toFixed(1)}`);
    parts.push(`${freeGiB}/${totalGiB} GiB RAM`);
    if (node.telemetry.activeJobs > 0 || node.telemetry.queuedJobs > 0) {
      parts.push(`${node.telemetry.activeJobs} active / ${node.telemetry.queuedJobs} queued`);
    }
  }
  if (node.draining) parts.push("DRAINING");
  return parts.join(" · ");
}

function parseLinkPayload(raw: string): {
  nodeId?: string;
  nodeCertPem?: string;
  profile?: NodeExecutionProfile;
  endpoint?: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.nodeCertPem !== "string") return null;
    const prof = parsed.profile;
    const validProfile =
      prof === "full-user" || prof === "scoped-user" || prof === "multi-tenant-system"
        ? prof
        : undefined;
    return {
      nodeId: typeof parsed.nodeId === "string" ? parsed.nodeId : undefined,
      nodeCertPem: parsed.nodeCertPem,
      profile: validProfile,
      endpoint: typeof parsed.listenAddr === "string" ? parsed.listenAddr : undefined,
    };
  } catch {
    return null;
  }
}

function ProfileChoiceButton({
  value,
  selected,
  onSelect,
}: {
  value: NodeExecutionProfile;
  selected: boolean;
  onSelect: (profile: NodeExecutionProfile) => void;
}) {
  const handlePress = useCallback(() => onSelect(value), [onSelect, value]);
  return (
    <Button size="sm" variant={selected ? "default" : "outline"} onPress={handlePress}>
      {value}
    </Button>
  );
}

function NodeListItem({
  node,
  auditOpen,
  auditState,
  onToggleAudit,
  onToggleDrain,
  onRemove,
}: {
  node: NodeSummary;
  auditOpen: boolean;
  auditState: AuditPanelState | null;
  onToggleAudit: (nodeId: string) => void;
  onToggleDrain: (node: NodeSummary) => void;
  onRemove: (nodeId: string) => void;
}) {
  const handleAudit = useCallback(() => onToggleAudit(node.nodeId), [onToggleAudit, node.nodeId]);
  const handleDrain = useCallback(() => onToggleDrain(node), [onToggleDrain, node]);
  const handleRemove = useCallback(() => onRemove(node.nodeId), [onRemove, node.nodeId]);

  return (
    <View style={styles.nodeRow} testID={`settings-node-row-${node.nodeId}`}>
      <View style={styles.nodeMeta}>
        <Text style={styles.nodeTitle}>{node.label}</Text>
        <Text style={settingsStyles.rowHint}>{formatTelemetry(node)}</Text>
        <Text style={styles.subHint}>
          {node.endpoint} · Audit seq #{node.auditHeadSeq} · FP {node.fingerprint.slice(0, 12)}
        </Text>
        {node.tailscaleWarning ? (
          <Text style={styles.warnText}>{node.tailscaleWarning}</Text>
        ) : null}
        {node.error ? <Text style={styles.errorText}>{node.error}</Text> : null}
      </View>
      <View style={styles.rowActions}>
        <Button size="sm" variant="ghost" onPress={handleAudit}>
          {auditOpen ? "Hide audit" : "Audit"}
        </Button>
        <Button size="sm" variant="ghost" onPress={handleDrain}>
          {node.draining ? "Resume" : "Drain"}
        </Button>
        <Button size="sm" variant="ghost" onPress={handleRemove}>
          Revoke
        </Button>
      </View>
      {auditOpen && auditState ? (
        <View style={styles.auditBox} testID={`settings-node-audit-${node.nodeId}`}>
          <Text style={styles.auditHeader}>
            {auditState.verified
              ? `Verified hash chain (${auditState.headSeq} signed records)`
              : `Audit chain warning: ${auditState.error ?? "unverified"}`}
          </Text>
          {auditState.entries.slice(0, 10).map((entry) => (
            <Text key={entry.seq} style={styles.auditLine}>
              #{entry.seq} [{entry.decision}] {entry.action} —{" "}
              {entry.commandSummary ?? entry.path ?? "-"}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function ExecutionNodesSection({ serverId }: { serverId: string | null }) {
  const client = useHostRuntimeClient(serverId ?? "");
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supported, setSupported] = useState(true);

  const [pairingOffer, setPairingOffer] = useState<NodePairingOffer | null>(null);
  const [showRegister, setShowRegister] = useState(false);
  const [label, setLabel] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [certOrJson, setCertOrJson] = useState("");
  const [profile, setProfile] = useState<NodeExecutionProfile>("full-user");
  const [submitting, setSubmitting] = useState(false);

  const [auditNodeId, setAuditNodeId] = useState<string | null>(null);
  const [auditState, setAuditState] = useState<AuditPanelState | null>(null);

  const loadNodes = useCallback(
    async (refresh = false) => {
      if (!client) return;
      setLoading(true);
      setError(null);
      try {
        const list = refresh ? await client.refreshNodes() : await client.listNodes();
        setSupported(true);
        setNodes(list);
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === "unsupported_capability") {
          setSupported(false);
        } else {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setLoading(false);
      }
    },
    [client],
  );

  useEffect(() => {
    void loadNodes(false);
  }, [loadNodes]);

  const handleRefresh = useCallback(() => {
    void loadNodes(true);
  }, [loadNodes]);

  const handleCreateOffer = useCallback(() => {
    if (!client) return;
    setError(null);
    void (async () => {
      try {
        const offer = await client.createNodePairingOffer({ direction: "inbound" });
        setPairingOffer(offer);
        setShowRegister(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [client]);

  const handleCancelRegister = useCallback(() => {
    setShowRegister(false);
    setPairingOffer(null);
  }, []);

  const handleRegister = useCallback(() => {
    if (!client) return;
    setSubmitting(true);
    setError(null);
    void (async () => {
      try {
        const parsed = parseLinkPayload(certOrJson);
        const nodeCertPem = parsed?.nodeCertPem ?? certOrJson.trim();
        const targetEndpoint = endpoint.trim() || parsed?.endpoint || "";
        if (!label.trim() || !targetEndpoint || !nodeCertPem) {
          throw new Error(
            "Provide a label, Tailscale host:port endpoint, and node certificate or link JSON.",
          );
        }
        await client.registerNode({
          nodeId: parsed?.nodeId,
          label: label.trim(),
          endpoint: targetEndpoint,
          nodeCertPem,
          profile: parsed?.profile ?? profile,
          direction: "inbound",
        });
        setLabel("");
        setEndpoint("");
        setCertOrJson("");
        setShowRegister(false);
        setPairingOffer(null);
        await loadNodes(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
    })();
  }, [client, certOrJson, endpoint, label, profile, loadNodes]);

  const handleToggleDrain = useCallback(
    (node: NodeSummary) => {
      if (!client) return;
      setError(null);
      void (async () => {
        try {
          await client.setNodeDrain(node.nodeId, !node.draining);
          await loadNodes(false);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })();
    },
    [client, loadNodes],
  );

  const handleRemove = useCallback(
    (nodeId: string) => {
      if (!client) return;
      setError(null);
      void (async () => {
        try {
          await client.removeNode(nodeId);
          if (auditNodeId === nodeId) {
            setAuditNodeId(null);
            setAuditState(null);
          }
          await loadNodes(false);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })();
    },
    [client, auditNodeId, loadNodes],
  );

  const handleViewAudit = useCallback(
    (nodeId: string) => {
      if (!client) return;
      if (auditNodeId === nodeId) {
        setAuditNodeId(null);
        setAuditState(null);
        return;
      }
      setError(null);
      void (async () => {
        try {
          const res = await client.listNodeAudit(nodeId, 30);
          setAuditNodeId(nodeId);
          setAuditState({
            verified: res.verified,
            headSeq: res.headSeq,
            entries: res.entries,
            error: res.error,
          });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })();
    },
    [client, auditNodeId],
  );

  if (!serverId || !supported) return null;

  return (
    <SettingsGroup title="Execution nodes">
      <SettingsCard testID="settings-execution-nodes-card">
        <View style={styles.headerActions}>
          <Button
            variant="default"
            size="sm"
            onPress={handleCreateOffer}
            testID="settings-nodes-link-btn"
          >
            Link node
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onPress={handleRefresh}
            disabled={loading}
            testID="settings-nodes-refresh-btn"
          >
            {loading ? "Refreshing..." : "Refresh"}
          </Button>
        </View>

        {error ? (
          <Text style={styles.errorText} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}

        {pairingOffer && showRegister ? (
          <View style={styles.pairBox} testID="settings-nodes-pair-box">
            <Text style={styles.pairTitle}>1. Run on the target machine</Text>
            <Text selectable style={styles.monoBox}>
              {pairingOffer.command}
            </Text>
            <Text style={styles.pairHint}>
              Expires {new Date(pairingOffer.expiresAt).toLocaleTimeString()} · Host FP{" "}
              {pairingOffer.hostFingerprint.slice(0, 12)}
            </Text>

            <Text style={styles.pairTitle}>2. Pin &amp; register the linked node</Text>
            <EditingTextInput
              style={styles.input}
              placeholder="Label (e.g. Mac Studio or M5 Max)"
              initialValue={label}
              onChangeText={setLabel}
              testID="settings-nodes-label-input"
            />
            <EditingTextInput
              style={styles.input}
              placeholder="Tailscale endpoint (e.g. studio.tailnet.ts.net:9443)"
              initialValue={endpoint}
              onChangeText={setEndpoint}
              autoCapitalize="none"
              testID="settings-nodes-endpoint-input"
            />
            <EditingTextInput
              style={[styles.input, styles.multilineInput]}
              placeholder="Paste output JSON from `vorteo-node link` or node.crt PEM"
              initialValue={certOrJson}
              onChangeText={setCertOrJson}
              multiline
              autoCapitalize="none"
              testID="settings-nodes-cert-input"
            />
            <View style={styles.profileRow}>
              {PROFILES.map((p) => (
                <ProfileChoiceButton
                  key={p}
                  value={p}
                  selected={profile === p}
                  onSelect={setProfile}
                />
              ))}
            </View>
            <View style={styles.headerActions}>
              <Button
                variant="default"
                size="sm"
                onPress={handleRegister}
                disabled={submitting}
                testID="settings-nodes-save-btn"
              >
                {submitting ? "Pinning..." : "Register node"}
              </Button>
              <Button variant="ghost" size="sm" onPress={handleCancelRegister}>
                Cancel
              </Button>
            </View>
          </View>
        ) : null}

        {nodes.length === 0 ? (
          <View style={styles.emptyRow}>
            <Text style={settingsStyles.rowHint}>
              No remote execution nodes linked yet. Click “Link node” to attach your M5, Mac Studio,
              or a Linux workstation.
            </Text>
          </View>
        ) : (
          nodes.map((node) => (
            <NodeListItem
              key={node.nodeId}
              node={node}
              auditOpen={auditNodeId === node.nodeId}
              auditState={auditState}
              onToggleAudit={handleViewAudit}
              onToggleDrain={handleToggleDrain}
              onRemove={handleRemove}
            />
          ))
        )}
      </SettingsCard>
    </SettingsGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
  headerActions: {
    flexDirection: "row",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    flexWrap: "wrap",
  },
  emptyRow: {
    padding: theme.spacing[3],
  },
  nodeRow: {
    padding: theme.spacing[3],
    gap: theme.spacing[2],
  },
  nodeMeta: {
    gap: 2,
  },
  nodeTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  subHint: {
    fontSize: theme.fontSize.code,
    color: theme.colors.foregroundMuted,
  },
  rowActions: {
    flexDirection: "row",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  pairBox: {
    padding: theme.spacing[3],
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
  },
  pairTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  pairHint: {
    fontSize: theme.fontSize.code,
    color: theme.colors.foregroundMuted,
  },
  monoBox: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.sm,
  },
  input: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.sm,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
  },
  multilineInput: {
    minHeight: 72,
    textAlignVertical: "top",
  },
  profileRow: {
    flexDirection: "row",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  auditBox: {
    padding: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.sm,
    gap: 4,
  },
  auditHeader: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  auditLine: {
    fontFamily: theme.fontFamily.mono,
    fontSize: 11,
    color: theme.colors.foregroundMuted,
  },
  errorText: {
    paddingHorizontal: theme.spacing[3],
    paddingBottom: theme.spacing[2],
    fontSize: theme.fontSize.code,
    color: theme.colors.destructive,
  },
  warnText: {
    fontSize: theme.fontSize.code,
    color: theme.colors.statusWarning,
  },
}));
