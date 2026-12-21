import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { resolveProfileNodeAccess, type ProfileNodeAccess } from "@getpaseo/protocol/agent-profile";
import type { NodeSummary } from "@getpaseo/protocol/nodes";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useHostFeature } from "@/runtime/host-features";
import { PROFILE_NODE_ACCESS_UPDATE_MESSAGE } from "@/agent-profiles/internal/capabilities";
import {
  buildNodeAccessCards,
  makeLinkedNodePrimary,
  makeMainHostPrimary,
  setNodeAccessMode,
  toggleLinkedNode,
  toggleMainHost,
  type NodeAccessCardItem,
} from "./node-access-model";
import { useExecutionNodes } from "./use-execution-nodes";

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

function NodeCardRow({
  card,
  disabled,
  onToggle,
  onMakePrimary,
}: {
  card: NodeAccessCardItem;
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
  if (card.isPrimary) {
    selectionText = "Primary node";
  } else if (card.selected) {
    selectionText = "Checked";
  }
  const subtitle = `${card.statusLabel} · ${card.tierLabel} · ${selectionText}`;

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
      style={[
        styles.nodeCard,
        card.selected && styles.nodeCardSelected,
        card.missing && styles.nodeCardMissing,
      ]}
      testID={`profile-node-card-${card.id}`}
    >
      <PressHighlight
        onPress={handleToggle}
        disabled={disabled}
        accessibilityRole="checkbox"
        accessibilityState={checkboxState}
        accessibilityLabel={`${card.label}, ${subtitle}`}
        style={styles.nodeCardMain}
        testID={`profile-node-toggle-${card.id}`}
      >
        <View style={styles.nodeTitleRow}>
          <View
            style={[
              styles.statusDot,
              card.online ? styles.statusDotOnline : styles.statusDotOffline,
            ]}
          />
          <Text style={styles.nodeName} numberOfLines={1}>
            {card.label}
          </Text>
        </View>
        <Text style={styles.nodeSubtitle} numberOfLines={2}>
          {subtitle}
        </Text>
      </PressHighlight>

      <View style={styles.nodeActions}>
        {primaryControl}

        {!card.isPrimary ? (
          <PressHighlight
            onPress={handleToggle}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={card.selected ? `Disable ${card.label}` : `Enable ${card.label}`}
            style={[styles.statePill, card.selected ? styles.statePillOn : styles.statePillOff]}
            testID={`profile-node-state-${card.id}`}
          >
            <Text
              style={[
                styles.statePillText,
                card.selected ? styles.statePillTextOn : styles.statePillTextOff,
              ]}
            >
              {card.selected ? "✓ On" : "Off"}
            </Text>
          </PressHighlight>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Locked A1 per-profile Node access selector:
 * - 2-way segmented toggle: `None (Chat only)` vs `Selected nodes`
 * - Calm plain-English chat-only card when `None (Chat only)` is active
 * - Selectable node cards for Home + linked Execution Nodes with live status, access tier,
 *   and `★ Primary` selector when multiple nodes are checked.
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

  const selectNone = useCallback(() => {
    if (isNone || effectiveDisabled) return;
    onChange(setNodeAccessMode(value, "none"));
  }, [effectiveDisabled, isNone, onChange, value]);

  const selectNodes = useCallback(() => {
    if (!isNone || effectiveDisabled) return;
    onChange(setNodeAccessMode(value, "selected"));
  }, [effectiveDisabled, isNone, onChange, value]);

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
  const noneTabState = useMemo(
    () => ({ selected: isNone, disabled: effectiveDisabled }),
    [isNone, effectiveDisabled],
  );
  const selectedTabState = useMemo(
    () => ({ selected: !isNone, disabled: effectiveDisabled }),
    [isNone, effectiveDisabled],
  );

  return (
    <View style={styles.container} testID="profile-node-access-field">
      {!supportsEnforcement ? (
        <View style={styles.chatOnlyCard} testID="profile-node-access-unsupported">
          <Text style={styles.chatOnlyTitle}>Daemon update required</Text>
          <Text style={styles.chatOnlyBody}>{PROFILE_NODE_ACCESS_UPDATE_MESSAGE}</Text>
        </View>
      ) : null}
      <View style={styles.segmented} accessibilityRole="tablist">
        <PressHighlight
          onPress={selectNone}
          disabled={effectiveDisabled}
          accessibilityRole="tab"
          accessibilityState={noneTabState}
          style={[styles.segment, isNone && styles.segmentSelected]}
          testID="profile-node-access-mode-none"
        >
          <Text style={[styles.segmentText, isNone && styles.segmentTextSelected]}>
            None (Chat only)
          </Text>
        </PressHighlight>
        <PressHighlight
          onPress={selectNodes}
          disabled={effectiveDisabled}
          accessibilityRole="tab"
          accessibilityState={selectedTabState}
          style={[styles.segment, !isNone && styles.segmentSelected]}
          testID="profile-node-access-mode-selected"
        >
          <Text style={[styles.segmentText, !isNone && styles.segmentTextSelected]}>
            Selected nodes
          </Text>
        </PressHighlight>
      </View>

      {isNone && supportsEnforcement ? (
        <View style={styles.chatOnlyCard} testID="profile-node-access-chat-only-note">
          <Text style={styles.chatOnlyTitle}>Chat-only mode</Text>
          <Text style={styles.chatOnlyBody}>
            This profile behaves like a cloud chatbot with no file reads, writes, or local tools on
            any node.
          </Text>
        </View>
      ) : null}
      {!isNone ? (
        <View style={styles.nodeList} testID="profile-node-access-node-list">
          {cards.map((card) => (
            <NodeCardRow
              key={card.id}
              card={card}
              disabled={effectiveDisabled}
              onToggle={handleToggleCard}
              onMakePrimary={handleMakePrimary}
            />
          ))}
          {isRemoteOnlyGuidance ? (
            <Text style={styles.emptyHint} testID="profile-node-access-remote-only-hint">
              Threads still start on Home; with Home off, the thread is told to work on the Nodes
              instead. It is a preference, not a fence.
            </Text>
          ) : null}
          {!hasRemoteNodes ? (
            <Text style={styles.emptyHint} testID="profile-node-access-empty-hint">
              No Nodes linked yet. Home is ready for coding, or choose None (Chat only).
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[3],
  },
  segmented: {
    flexDirection: "row",
    gap: theme.spacing[2],
    padding: 3,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  segment: {
    flex: 1,
    minHeight: 38,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  segmentSelected: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.accent,
  },
  segmentText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
  segmentTextSelected: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
  },
  chatOnlyCard: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.statusSuccess,
    backgroundColor: theme.colors.surface1,
    gap: theme.spacing[1],
  },
  chatOnlyTitle: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  chatOnlyBody: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    lineHeight: 20,
  },
  nodeList: {
    gap: theme.spacing[2],
  },
  nodeCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  nodeCardSelected: {
    borderColor: theme.colors.statusSuccess,
    backgroundColor: theme.colors.surface1,
  },
  nodeCardMissing: {
    borderStyle: "dashed",
  },
  nodeCardMain: {
    flex: 1,
    minWidth: 0,
    gap: 2,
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
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  nodeSubtitle: {
    fontSize: theme.fontSize.code,
    color: theme.colors.foregroundMuted,
    paddingLeft: 16,
  },
  nodeActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexShrink: 0,
  },
  primaryBadge: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.colors.statusWarning,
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
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  makePrimaryText: {
    fontSize: theme.fontSize.code,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  statePill: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    minWidth: 44,
    alignItems: "center",
  },
  statePillOn: {
    borderColor: theme.colors.statusSuccess,
    backgroundColor: theme.colors.statusSuccessTint,
  },
  statePillOff: {
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  statePillText: {
    fontSize: theme.fontSize.code,
    fontWeight: theme.fontWeight.semibold,
  },
  statePillTextOn: {
    color: theme.colors.statusSuccess,
  },
  statePillTextOff: {
    color: theme.colors.foregroundMuted,
  },
  emptyHint: {
    fontSize: theme.fontSize.code,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: theme.spacing[1],
    marginTop: 2,
  },
}));
