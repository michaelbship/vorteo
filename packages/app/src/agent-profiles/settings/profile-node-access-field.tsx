import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { Check } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { resolveProfileNodeAccess, type ProfileNodeAccess } from "@getpaseo/protocol/agent-profile";
import type { NodeSummary } from "@getpaseo/protocol/nodes";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useHostFeature } from "@/runtime/host-features";
import { PROFILE_NODE_ACCESS_UPDATE_MESSAGE } from "@/agent-profiles/internal/capabilities";
import {
  buildNodeAccessCards,
  makeLinkedNodePrimary,
  makeMainHostPrimary,
  toggleLinkedNode,
  toggleMainHost,
  type NodeAccessCardItem,
} from "./node-access-model";
import { useExecutionNodes } from "./use-execution-nodes";
import type { Theme } from "@/styles/theme";
import { hoverStyle } from "@/styles/hover";

const CheckIcon = withUnistyles(Check);

export interface ProfileNodeAccessFieldProps {
  serverId: string;
  value: ProfileNodeAccess | undefined;
  onChange: (value: ProfileNodeAccess) => void;
  disabled?: boolean;
  /** Optional capability override for tests; defaults to host feature `agentProfileNodeAccess`. */
  supportsEnforcement?: boolean;
  mainHostLabel?: string;
  /** Optional node list override for deterministic tests and captures. */
  nodes?: readonly NodeSummary[];
}

const checkColor = (theme: Theme) => ({
  color: theme.colors.accentForeground ?? theme.colors.surface0,
});

function NodeRow({
  card,
  last,
  disabled,
  onToggle,
  onMakePrimary,
}: {
  card: NodeAccessCardItem;
  last: boolean;
  disabled: boolean;
  onToggle: (card: NodeAccessCardItem) => void;
  onMakePrimary: (card: NodeAccessCardItem) => void;
}): ReactElement {
  const handleToggle = useCallback(() => onToggle(card), [card, onToggle]);
  const handleMakePrimary = useCallback(() => onMakePrimary(card), [card, onMakePrimary]);
  const checkboxState = useMemo(
    () => ({ checked: card.selected, disabled }),
    [card.selected, disabled],
  );

  let selectionText = "Not selected";
  if (card.isPrimary) selectionText = "Primary node";
  else if (card.selected) selectionText = "Selected";
  const subtitle = `${card.statusLabel} · ${card.tierLabel}`;

  let primaryControl: ReactElement | null = null;
  if (card.isPrimary) {
    primaryControl = (
      <View style={styles.primaryBadge} testID={`profile-node-primary-badge-${card.id}`}>
        <Text style={styles.primaryBadgeText}>★ Primary</Text>
      </View>
    );
  } else if (card.canMakePrimary) {
    primaryControl = (
      <PressHighlight
        onPress={handleMakePrimary}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={`Make ${card.label} primary node`}
        style={styles.makePrimaryButton}
        testID={`profile-node-make-primary-${card.id}`}
      >
        <Text style={styles.makePrimaryText}>★ Make primary</Text>
      </PressHighlight>
    );
  }

  return (
    <View
      style={[styles.nodeRow, !last && styles.nodeRowDivider]}
      testID={`profile-node-card-${card.id}`}
    >
      <PressHighlight
        onPress={handleToggle}
        disabled={disabled}
        accessibilityRole="checkbox"
        accessibilityState={checkboxState}
        accessibilityLabel={`${card.label}, ${subtitle} · ${selectionText}`}
        style={styles.nodeRowMain}
        testID={`profile-node-toggle-${card.id}`}
      >
        <View style={[styles.check, card.selected && styles.checkOn]}>
          {card.selected ? <CheckIcon size={14} strokeWidth={3} uniProps={checkColor} /> : null}
        </View>
        <View style={styles.nodeText}>
          <View style={styles.nodeTitleRow}>
            <Text
              style={[styles.nodeName, card.missing && styles.nodeNameMissing]}
              numberOfLines={1}
            >
              {card.label}
            </Text>
            <View
              style={[
                styles.statusDot,
                card.online ? styles.statusDotOnline : styles.statusDotOffline,
              ]}
            />
          </View>
          <Text style={styles.nodeSubtitle} numberOfLines={2}>
            {subtitle}
          </Text>
        </View>
      </PressHighlight>
      {primaryControl ? <View style={styles.nodeActions}>{primaryControl}</View> : null}
    </View>
  );
}

/**
 * Per-profile Nodes selector: one card listing Home and the linked Execution Nodes. Each row is
 * selected or deselected on its own, with a `★ Primary` choice once several are selected. With
 * every row deselected the profile is chat-only, and a note under the list says so.
 */
export function ProfileNodeAccessField({
  serverId,
  value,
  onChange,
  disabled = false,
  supportsEnforcement: supportsEnforcementOverride,
  mainHostLabel,
  nodes: nodesOverride,
}: ProfileNodeAccessFieldProps): ReactElement {
  const hostSupportsEnforcement = useHostFeature(serverId, "agentProfileNodeAccess");
  const supportsEnforcement = supportsEnforcementOverride ?? hostSupportsEnforcement;
  const effectiveDisabled = disabled || !supportsEnforcement;
  const fetchedNodes = useExecutionNodes(nodesOverride ? null : serverId);
  const nodes = nodesOverride ?? fetchedNodes;
  const resolved = useMemo(() => resolveProfileNodeAccess(value), [value]);
  const isNone = resolved.mode === "none";

  const cards = useMemo(
    () =>
      buildNodeAccessCards({
        nodeAccess: value,
        nodes,
        mainHostLabel,
      }),
    [value, nodes, mainHostLabel],
  );

  const handleToggleCard = useCallback(
    (card: NodeAccessCardItem) => {
      if (effectiveDisabled) return;
      if (card.kind === "main-host") {
        onChange(toggleMainHost(value));
      } else {
        onChange(toggleLinkedNode(value, card.id));
      }
    },
    [effectiveDisabled, onChange, value],
  );

  const handleMakePrimary = useCallback(
    (card: NodeAccessCardItem) => {
      if (effectiveDisabled) return;
      if (card.kind === "main-host") {
        onChange(makeMainHostPrimary(value));
      } else {
        onChange(makeLinkedNodePrimary(value, card.id));
      }
    },
    [effectiveDisabled, onChange, value],
  );

  const hasRemoteNodes = cards.length > 1;
  const isRemoteOnlyGuidance =
    resolved.mode === "selected" && !resolved.includeMainHost && resolved.nodeIds.length > 0;

  return (
    <View style={styles.container} testID="profile-node-access-field">
      {!supportsEnforcement ? (
        <View style={styles.note} testID="profile-node-access-unsupported">
          <Text style={styles.noteTitle}>Daemon update required</Text>
          <Text style={styles.noteBody}>{PROFILE_NODE_ACCESS_UPDATE_MESSAGE}</Text>
        </View>
      ) : null}
      <View style={styles.nodeList} testID="profile-node-access-node-list">
        {cards.map((card, index) => (
          <NodeRow
            key={card.id}
            card={card}
            last={index === cards.length - 1}
            disabled={effectiveDisabled}
            onToggle={handleToggleCard}
            onMakePrimary={handleMakePrimary}
          />
        ))}
      </View>
      {isNone && supportsEnforcement ? (
        <View style={styles.note} testID="profile-node-access-chat-only-note">
          <Text style={styles.noteTitle}>Chat-only mode</Text>
          <Text style={styles.noteBody}>
            No Nodes are selected, so this profile behaves like a cloud chatbot with no file reads,
            writes, or local tools on any node.
          </Text>
        </View>
      ) : null}
      {isRemoteOnlyGuidance ? (
        <Text style={styles.emptyHint} testID="profile-node-access-remote-only-hint">
          Threads still start on Home; with Home off, the thread is told to work on the Nodes
          instead. It is a preference, not a fence.
        </Text>
      ) : null}
      {!hasRemoteNodes && !isNone ? (
        <Text style={styles.emptyHint} testID="profile-node-access-empty-hint">
          No Nodes linked yet. Home is ready for coding; deselect it for a chat-only profile.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[2],
  },
  note: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    gap: theme.spacing[1],
  },
  noteTitle: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  noteBody: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  // One card, like the Models list above it.
  nodeList: {
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  nodeRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  nodeRowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  nodeRowMain: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    ...hoverStyle({ backgroundColor: theme.colors.hoverFill }),
  },
  check: {
    width: 20,
    height: 20,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1.5,
    borderColor: theme.colors.foregroundExtraMuted,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  checkOn: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.accent,
  },
  nodeText: {
    flex: 1,
    minWidth: 0,
  },
  nodeTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  statusDotOnline: {
    backgroundColor: theme.colors.statusDotSuccess,
  },
  statusDotOffline: {
    backgroundColor: theme.colors.foregroundExtraMuted,
  },
  nodeName: {
    flexShrink: 1,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  nodeNameMissing: {
    color: theme.colors.foregroundMuted,
  },
  nodeSubtitle: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  nodeActions: {
    flexShrink: 0,
    paddingRight: theme.spacing[3],
  },
  primaryBadge: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: theme.colors.statusWarningTint,
  },
  primaryBadgeText: {
    fontSize: theme.fontSize.code,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.statusWarning,
  },
  makePrimaryButton: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: theme.colors.surface2,
  },
  makePrimaryText: {
    fontSize: theme.fontSize.code,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  emptyHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
