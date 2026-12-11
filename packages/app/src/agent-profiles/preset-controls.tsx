import { EnvironmentPresetMenu } from "./environment-preset-menu";
import { AccountDisconnectedIcon } from "@/provider-usage/reconnect-control";
import { RemainingRing } from "@/provider-usage/remaining-ring";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { AgentFeature, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { Text, View } from "react-native";
import { useWindowDimensions } from "@/appearance/interface-geometry";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { Combobox, type ComboboxDesktopPlacement } from "@/components/ui/combobox";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useProviderIcon } from "@/components/provider-icons";
import { AgentProfileGlyph } from "./internal/agent-profile-glyph";
import { resolveAgentProfileIconKey } from "./internal/profile-appearance";
import { usePresetData } from "./use-preset-data";
import type { AgentProfilePicker, ProfileApplyChoices } from "./internal/use-agent-profile-picker";
import { useAgentProfiles } from "./internal/use-agent-profiles";
import { NEW_WORKSPACE_CARD_HEIGHT, useIsCompactFormFactor } from "@/constants/layout";
import { useVortonTouch } from "@/vorton-touch";
import type { RingReading } from "@/provider-usage/ring-reading";
import { useCompactProfileName } from "./use-compact-profile-name";
import { canonicalProfileId } from "@getpaseo/protocol/provider-preferences";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { selectedPresetPresentation } from "./selected-preset-presentation";
import { effectiveReasoning } from "./shared-choices";
import { activeConfiguration } from "./active-configuration";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";

const PROFILE_SNAP_POINTS = ["90%"];
const PendingSpinner = withUnistyles(LoadingSpinner, (theme) => ({
  color: theme.colors.foregroundMuted,
}));
const EMPTY_OPTIONS: { id: string; label: string }[] = [];

/**
 * The ring's detail: opened by hovering on a computer, or by a held press on a touch screen. The
 * held press is offered on touch screens only: React Native Web would turn a slow mouse click into
 * a held press and cancel the menu. The detail closes when the ring hides, so it never reopens by
 * itself when the ring comes back.
 */
function useRingDetail(input: {
  showRing: boolean;
  waiting: boolean;
  showWarning: boolean;
  touch: boolean;
}) {
  const visible = input.showRing && !input.waiting && !input.showWarning;
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  useEffect(() => {
    if (!visible) setOpen(false);
  }, [visible]);
  return { open: visible && open, setOpen, hold: visible && input.touch ? show : undefined };
}

function resolveSelectedProviderId(input: {
  currentProvider?: string;
  selectedProvider?: string;
  definitions: AgentProfile[] | null;
  selectedProfileId?: string;
}): string | undefined {
  if (input.currentProvider) return input.currentProvider;
  if (input.selectedProvider) return input.selectedProvider;
  return input.definitions?.find((row) => row.id === input.selectedProfileId)?.provider;
}

function resolveSelectedProfileIcon(input: {
  selectedIcon?: string;
  definitions: AgentProfile[] | null;
  selectedProfileId?: string;
}): string | null {
  const raw =
    input.selectedIcon ||
    input.definitions?.find((row) => row.id === input.selectedProfileId)?.icon;
  return resolveAgentProfileIconKey(raw);
}

/** The provider and profile icon the control shows for the selected profile. */
function selectedAppearance(input: {
  currentProvider?: string;
  selected?: { provider?: string; icon?: string };
  definitions: AgentProfile[] | null;
  selectedProfileId?: string;
}): { providerId: string | undefined; profileIcon: string | null } {
  return {
    providerId: resolveSelectedProviderId({
      currentProvider: input.currentProvider,
      selectedProvider: input.selected?.provider,
      definitions: input.definitions,
      selectedProfileId: input.selectedProfileId,
    }),
    profileIcon: resolveSelectedProfileIcon({
      selectedIcon: input.selected?.icon,
      definitions: input.definitions,
      selectedProfileId: input.selectedProfileId,
    }),
  };
}

function PresetProviderGlyph({
  profileIcon,
  providerId,
  serverId,
  size,
}: {
  profileIcon?: string | null;
  providerId?: string;
  serverId: string | null;
  size: number;
}) {
  const ProviderIcon = useProviderIcon(providerId ?? "", serverId);
  if (profileIcon) return <AgentProfileGlyph icon={profileIcon} color="none" size={size} />;
  if (!providerId) return null;
  return <ProviderIcon size={size} color={styles.providerIcon.color} />;
}

function PresetStatusIcon({
  waiting,
  showWarning,
  showRing,
  ring,
  stale,
  status,
  detail,
  profileIcon,
  providerId,
  serverId,
}: {
  waiting: boolean;
  showWarning: boolean;
  showRing: boolean;
  ring: RingReading;
  stale: boolean;
  status: string | null;
  detail: ReturnType<typeof useRingDetail>;
  profileIcon?: string | null;
  providerId?: string;
  serverId: string | null;
}) {
  if (waiting) return <PendingSpinner size="small" style={styles.pendingRing} />;
  if (showWarning) return <AccountDisconnectedIcon />;
  if (showRing) {
    return (
      <RemainingRing
        ring={ring}
        stale={stale}
        status={status}
        detailOpen={detail.open}
        onDetailOpenChange={detail.setOpen}
      />
    );
  }
  return (
    <PresetProviderGlyph
      profileIcon={profileIcon}
      providerId={providerId}
      serverId={serverId}
      size={16}
    />
  );
}

interface PresetControlsProps {
  inline?: boolean;
  /** One short line under the accounts, for a standing pay-per-use choice (a new thread). */
  accountNote?: string;
  serverId: string | null;
  profiles: AgentProfilePicker;
  selectedProfileId?: string;
  selectedProfileName?: string;
  activeProfileId?: string;
  currentProvider?: string;
  currentModel?: string | null;
  currentThinkingOptionId?: string | null;
  /** The running thread's model or level is a default nothing recorded. */
  currentModelIsDefault?: boolean;
  currentThinkingIsDefault?: boolean;
  /** A running conversation's permissions and feature values, for its caption without a profile. */
  currentModeId?: string | null;
  currentFeatures?: readonly AgentFeature[];
  quotaPausedAt?: string;
  onEdit?: () => void;
  /** Opens the profile editor filled with the conversation's own settings. */
  onSaveOwnSettings?: () => void;
  disabled: boolean;
  /** Opens the picker on behalf of an action outside the composer. */
  openRequested?: boolean;
  onOpenRequestHandled?: () => void;
  /**
   * Where the desktop picker opens. Above suits the composer at the bottom of the screen. "fit"
   * suits a control anywhere on a page: the picker opens on the side with room for all of it, or
   * else on the larger side, shortened to that side's space. Its detail list then scrolls inside
   * the picker while the Activate button stays in the window.
   */
  desktopPlacement?: ComboboxDesktopPlacement | "fit";
}

const PICKER_HEIGHT = 520;
// The combobox's collision padding and offset, so a fitted picker never touches the window edge.
const PICKER_MARGIN = 16;
/** The side and height a picker anchored at `top`..`bottom` fits in a window `windowHeight` tall. */
export function fitPresetPicker(input: { top: number; bottom: number; windowHeight: number }): {
  placement: ComboboxDesktopPlacement;
  height: number;
} {
  const below = input.windowHeight - input.bottom - PICKER_MARGIN;
  const above = input.top - PICKER_MARGIN;
  if (below >= PICKER_HEIGHT) return { placement: "bottom-start", height: PICKER_HEIGHT };
  if (above >= PICKER_HEIGHT) return { placement: "top-start", height: PICKER_HEIGHT };
  // The picker is portaled, so it never scrolls with the page: it must fit the side it opens on.
  const placement = below >= above ? "bottom-start" : "top-start";
  return { placement, height: Math.max(below, above) };
}
export function activePresetPicker(input: {
  enabled?: boolean;
  supported: boolean;
  picker: AgentProfilePicker | null;
}) {
  return input.enabled && input.supported ? input.picker : null;
}
/** The composer's live choices win; the selected profile fills anything not yet resolved. */
function selectedReasoning(input: {
  definition: AgentProfile | undefined;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  currentProvider?: string;
  currentModel?: string | null;
  currentThinkingOptionId?: string | null;
}) {
  const provider = input.currentProvider ?? input.definition?.provider;
  return effectiveReasoning({
    entry: input.entries?.find((entry) => entry.provider === provider),
    model: input.currentModel ?? input.definition?.model,
    thinkingOptionId: input.currentThinkingOptionId ?? input.definition?.thinkingOptionId,
  });
}

/** Opens the picker, first fitting it to the window when the placement is "fit". */
function usePickerFit(
  desktopPlacement: ComboboxDesktopPlacement | "fit",
  anchorRef: RefObject<View | null>,
  setOpen: (open: boolean) => void,
) {
  const { height: windowHeight } = useWindowDimensions();
  const [fitted, setFitted] = useState<ReturnType<typeof fitPresetPicker> | null>(null);
  const show = useCallback(() => {
    const anchor = anchorRef.current;
    if (desktopPlacement !== "fit" || !anchor) {
      setOpen(true);
      return;
    }
    anchor.measureInWindow((_x, y, _width, height) => {
      setFitted(fitPresetPicker({ top: y, bottom: y + height, windowHeight }));
      setOpen(true);
    });
  }, [anchorRef, desktopPlacement, setOpen, windowHeight]);
  if (desktopPlacement !== "fit")
    return { show, placement: desktopPlacement, height: PICKER_HEIGHT };
  return {
    show,
    placement: fitted?.placement ?? ("bottom-start" as const),
    height: fitted?.height ?? PICKER_HEIGHT,
  };
}

/**
 * The menu's save entry, offered only while the button captions the conversation's own settings
 * and no saved profile already has them, so it never makes a duplicate.
 */
function useSaveOwnSettings(
  describesConversation: boolean,
  matchingProfileName: string | null,
  onSave: (() => void) | undefined,
  setOpen: (open: boolean) => void,
) {
  const save = useCallback(() => {
    setOpen(false);
    onSave?.();
  }, [onSave, setOpen]);
  return describesConversation && !matchingProfileName && onSave ? save : undefined;
}

export function PresetControls({
  inline = false,
  accountNote,
  serverId,
  profiles,
  selectedProfileId: storedProfileId,
  selectedProfileName,
  activeProfileId,
  currentProvider,
  currentModel,
  currentThinkingOptionId,
  currentModelIsDefault,
  currentThinkingIsDefault,
  currentModeId,
  currentFeatures,
  disabled,
  openRequested = false,
  onOpenRequestHandled,
  desktopPlacement = "top-start",
  onSaveOwnSettings,
}: PresetControlsProps) {
  const [openedHere, setOpenedHere] = useState(false);
  const open = openedHere || openRequested;
  const setOpen = useCallback(
    (next: boolean) => {
      setOpenedHere(next);
      if (!next && openRequested) onOpenRequestHandled?.();
    },
    [openRequested, onOpenRequestHandled],
  );
  const panelActive = useRetainedPanelActive();
  const touch = useVortonTouch();
  const selectionDisabled = disabled || Boolean(profiles.isApplying);
  const controlsRef = useRef<View>(null);
  const triggerAccessibilityState = useMemo(
    () => ({ expanded: open, busy: Boolean(profiles.isApplying) }),
    [open, profiles.isApplying],
  );
  const [now, setNow] = useState(Date.now);
  const anchorRef = useRef<View>(null);
  const isCompact = useIsCompactFormFactor();
  const controlsStyle = useMemo(
    () => [
      styles.controls,
      touch && styles.touchControls,
      touch && isCompact && styles.centerControls,
    ],
    [touch, isCompact],
  );
  const { width } = useWindowDimensions();
  const { profiles: definitions, accountIndependent } = useAgentProfiles(serverId);
  const { entries } = useProvidersSnapshot(serverId, { cwd: null });
  const { config } = useDaemonConfig(serverId);
  const preferences = config?.sharedProviderPreferences;
  const selectedProfileId =
    storedProfileId && preferences && accountIndependent
      ? canonicalProfileId(storedProfileId, preferences, config.providers)
      : storedProfileId;
  const hasLocalEndpoint = profiles.rows.some((row) => Boolean(row.localEndpoint));
  const active = panelActive;
  const { view, resetCounts } = usePresetData(serverId, active);
  // Refresh visible usage in the background without gating the menu.
  const refreshRef = useRef(profiles.refreshStatus);
  refreshRef.current = profiles.refreshStatus;
  const refreshingRef = useRef(profiles.isRefreshingStatus);
  refreshingRef.current = profiles.isRefreshingStatus;
  const lastRefresh = useRef(0);
  useEffect(() => {
    if (!active) return;
    const tick = () => {
      const timestamp = Date.now();
      setNow(timestamp);
      if (hasLocalEndpoint && !refreshingRef.current && timestamp - lastRefresh.current >= 60_000) {
        lastRefresh.current = timestamp;
        refreshRef.current?.();
      }
    };
    tick();
    const timer = setInterval(tick, 15_000);
    return () => clearInterval(timer);
  }, [active, hasLocalEndpoint, serverId]);
  useEffect(() => {
    if (!active) setOpen(false);
  }, [active, setOpen]);
  const selected = profiles.rows.find((row) => row.id === selectedProfileId);
  const { providerId: selectedProviderId, profileIcon: selectedProfileIcon } = selectedAppearance({
    currentProvider,
    selected,
    definitions,
    selectedProfileId,
  });
  const compactName = useCompactProfileName(controlsRef, isCompact);
  const reasoning = selectedReasoning({
    definition: definitions?.find((row) => row.id === selectedProfileId),
    entries,
    currentProvider,
    currentModel,
    currentThinkingOptionId,
  });
  const configuration = useMemo(
    () =>
      activeConfiguration({
        settings: {
          provider: currentProvider,
          model: currentModel,
          thinkingOptionId: currentThinkingOptionId,
          modeId: currentModeId,
          features: currentFeatures,
        },
        entry: entries?.find((entry) => entry.provider === currentProvider),
        definitions,
        providers: config?.providers,
      }),
    [
      currentProvider,
      currentModel,
      currentThinkingOptionId,
      currentModeId,
      currentFeatures,
      entries,
      definitions,
      config?.providers,
    ],
  );
  const {
    triggerLabel,
    describesConversation,
    showWarning,
    showRing,
    ring,
    statusLabel,
    accessibilityLabel,
  } = selectedPresetPresentation({
    compactName,
    selectedProfileId,
    selectedProfileName,
    currentProvider,
    selected,
    definitions,
    entries,
    view,
    now,
    resetCounts,
    reasoningLabel: reasoning?.label,
    configuration,
    currentModel,
    modelIsDefault: currentModelIsDefault,
    reasoningIsDefault: currentThinkingIsDefault,
  });
  const ringDetail = useRingDetail({
    showRing,
    waiting: Boolean(profiles.isApplying),
    showWarning,
    touch,
  });
  const fit = usePickerFit(desktopPlacement, anchorRef, setOpen);
  const show = fit.show;
  const select = useCallback(
    (id: string, choices?: ProfileApplyChoices) => {
      if (disabled || profiles.isApplying) return;
      profiles.applyProfile(id, choices);
      setOpen(false);
    },
    [disabled, profiles, setOpen],
  );
  const closeMenu = useCallback(() => setOpen(false), [setOpen]);
  const saveOwnSettings = useSaveOwnSettings(
    describesConversation,
    configuration.matchingProfileName,
    onSaveOwnSettings,
    setOpen,
  );
  if (inline)
    return (
      <View
        style={isCompact ? styles.inlineCompact : styles.inline}
        testID="new-workspace-profile-selector"
      >
        <EnvironmentPresetMenu
          inline
          accountNote={accountNote}
          now={now}
          serverId={serverId}
          profiles={profiles}
          selectedId={selectedProfileId}
          compact={isCompact}
          disabled={selectionDisabled}
          onApply={select}
          onClose={closeMenu}
          currentProvider={currentProvider}
          currentModel={currentModel}
          currentThinkingOptionId={currentThinkingOptionId}
        />
      </View>
    );
  return (
    <View ref={controlsRef} style={controlsStyle} testID="preset-controls">
      <View
        ref={anchorRef}
        collapsable={false}
        style={describesConversation ? styles.settingsTrigger : styles.trigger}
      >
        <ComboboxTrigger
          style={styles.toolbarTrigger}
          accessibilityRole="button"
          accessibilityState={triggerAccessibilityState}
          onPress={show}
          // A held press shows the ring's detail instead of opening the menu; a tap still opens it.
          onLongPress={ringDetail.hold}
          disabled={selectionDisabled}
          accessibilityLabel={accessibilityLabel}
          testID="agent-preset-selector"
        >
          <PresetStatusIcon
            waiting={Boolean(profiles.isApplying)}
            showWarning={showWarning}
            showRing={showRing}
            ring={ring}
            stale={Boolean(statusLabel)}
            status={statusLabel}
            detail={ringDetail}
            profileIcon={selectedProfileIcon}
            providerId={selectedProviderId}
            serverId={serverId}
          />
          <Text style={styles.toolbarText} numberOfLines={1}>
            {triggerLabel}
          </Text>
        </ComboboxTrigger>
      </View>
      <Combobox
        options={EMPTY_OPTIONS}
        value={selectedProfileId ?? ""}
        onSelect={select}
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        title=""
        mobileSnapPoints={PROFILE_SNAP_POINTS}
        desktopPlacement={fit.placement}
        desktopMinWidth={Math.min(1040, width - 32)}
        desktopFixedHeight={fit.height}
        desktopPreventInitialFlash
        desktopLockWidth
        desktopChildrenScrollEnabled={false}
        mobileChildrenScrollEnabled={false}
        keepOpenOnSelect
      >
        <EnvironmentPresetMenu
          now={now}
          key={`${open}-${isCompact}`}
          serverId={serverId}
          profiles={profiles}
          selectedId={selectedProfileId}
          activeProfileId={
            activeProfileId && preferences && accountIndependent
              ? canonicalProfileId(activeProfileId, preferences, config.providers)
              : activeProfileId
          }
          compact={isCompact}
          disabled={selectionDisabled}
          onApply={select}
          onClose={closeMenu}
          currentProvider={currentProvider}
          currentModel={currentModel}
          currentThinkingOptionId={currentThinkingOptionId}
          onSaveOwnSettings={saveOwnSettings}
        />
      </Combobox>
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  inline: {
    height: NEW_WORKSPACE_CARD_HEIGHT,
    maxHeight: "100%",
    flexShrink: 1,
    minHeight: 0,
    width: "100%",
  },
  inlineCompact: { height: 340, maxHeight: "100%", flexShrink: 1, minHeight: 0, width: "100%" },
  touchControls: { flexShrink: 1, flexWrap: "nowrap" },
  centerControls: { flex: 1, justifyContent: "flex-start", marginHorizontal: 0 },
  controls: {
    minWidth: 0,
    flexShrink: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  trigger: { minWidth: 0, maxWidth: 360, flexShrink: 1 },
  // Four settings and a matching profile outgrow a profile name's width; narrow composers shrink it.
  settingsTrigger: { minWidth: 0, maxWidth: 520, flexShrink: 1 },
  toolbarText: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
  toolbarTrigger: {
    gap: theme.spacing[1.5],
    height: 28,
    minHeight: 28,
    justifyContent: "center",
    paddingHorizontal: 0,
    borderWidth: 0,
    borderRadius: theme.borderRadius["2xl"],
  },
  pendingRing: { width: 28, height: 28 },
  providerIcon: { color: theme.colors.foregroundMuted },
}));
