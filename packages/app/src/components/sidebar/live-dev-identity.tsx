import { useCallback, useMemo, useState } from "react";
import {
  Text,
  View,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { AlertCircle, Clock, RefreshCw, Settings, Shield, Zap } from "lucide-react-native";
import {
  SidebarPopoverRoot,
  SidebarPopoverSurface,
  useSidebarPopoverAnchor,
} from "@/components/sidebar/sidebar-popover";
import { useIsHairlineAffordance } from "@/appearance/shape";
import { MenuItem, MenuSeparator } from "@/components/ui/menu";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusBadge } from "@/components/ui/status-badge";
import { openLiveDevInterface } from "@/execution-installation/live-dev-document";
import type {
  LiveDevInterface,
  LiveDevMark,
  LiveDevMarkState,
} from "@/execution-installation/live-dev-mark";
import type { Theme } from "@/styles/theme";

const GLYPH_SIZE = 11;
const ROW_ICON_SIZE = 14;
const GLYPHS = {
  bolt: withUnistyles(Zap),
  shield: withUnistyles(Shield),
  clock: withUnistyles(Clock),
  alert: withUnistyles(AlertCircle),
};
const STATE_GLYPH: Record<LiveDevMarkState, keyof typeof GLYPHS> = {
  live: "bolt",
  static: "shield",
  fallback: "alert",
  slow: "clock",
  starting: "clock",
  down: "alert",
  locked: "alert",
  local: "shield",
};
const ThemedRefresh = withUnistyles(RefreshCw);
const ThemedSettings = withUnistyles(Settings);
const successColor = (theme: Theme) => ({ color: theme.colors.statusDotSuccess });
const warningColor = (theme: Theme) => ({ color: theme.colors.statusDotWarning });
const errorColor = (theme: Theme) => ({ color: theme.colors.statusDotDanger });
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const TONE_COLOR = {
  success: successColor,
  muted: mutedColor,
  warning: warningColor,
  error: errorColor,
};
const UPDATES_ICON = <ThemedRefresh size={ROW_ICON_SIZE} uniProps={mutedColor} />;
const TYPE_ICON = <ThemedSettings size={ROW_ICON_SIZE} uniProps={mutedColor} />;

/** The switch has nothing chosen while a fallback stands in for Live dev. */
type SwitchValue = LiveDevInterface | "none";

function interfaceOptions(mark: LiveDevMark) {
  return [
    {
      value: "live" as SwitchValue,
      label: mark.chosen ? "Live dev" : "Retry live",
      testID: "live-dev-switch-live",
    },
    { value: "static" as SwitchValue, label: "Static", testID: "live-dev-switch-static" },
  ];
}

function LiveDevGlyph({ mark }: { mark: LiveDevMark }) {
  const Glyph = GLYPHS[STATE_GLYPH[mark.state]];
  return (
    <View testID="sidebar-live-dev-mark" pointerEvents="none">
      <Glyph size={GLYPH_SIZE} uniProps={TONE_COLOR[mark.tone]} />
    </View>
  );
}

interface LiveDevIdentityProps {
  name: string;
  versionText: string;
  mark: LiveDevMark;
  style: (state: PressableStateCallbackType) => StyleProp<ViewStyle>;
  nameStyle: StyleProp<TextStyle>;
  versionStyle: StyleProp<TextStyle>;
  onLayout: (event: LayoutChangeEvent) => void;
  onOpenUpdates: () => void;
  onOpenInstallationType: () => void;
  testID: string;
}

/**
 * The installation's name with a small Live dev mark. Pressing it opens what the floating button
 * used to hold: which interface this tab shows, the switch between them, and the two settings
 * that belong to it.
 */
export function LiveDevIdentity(props: LiveDevIdentityProps) {
  const { name, versionText, mark, onOpenUpdates, onOpenInstallationType } = props;
  const [open, setOpen] = useState(false);
  const options = useMemo(() => interfaceOptions(mark), [mark]);
  const chooseInterface = useCallback((target: SwitchValue) => {
    if (target === "none") return;
    setOpen(false);
    openLiveDevInterface(target);
  }, []);
  return (
    <SidebarPopoverRoot open={open} onOpenChange={setOpen}>
      <LiveDevIdentityTrigger {...props} open={open} onOpenChange={setOpen} />
      <SidebarPopoverSurface section="footer" title={name} testID="live-dev-panel">
        <View style={styles.panel}>
          <View style={styles.heading}>
            <View style={styles.headingText}>
              <Text style={styles.title}>{mark.title}</Text>
              <Text style={styles.meta} numberOfLines={1}>
                {mark.branch ? `${versionText} · ${mark.branch}` : versionText}
              </Text>
            </View>
            <StatusBadge label={mark.label} variant={mark.tone} />
          </View>
          {mark.canSwitch ? (
            <SegmentedControl
              options={options}
              value={mark.chosen ?? "none"}
              onValueChange={chooseInterface}
              accessibilityLabel="Interface in this browser"
            />
          ) : null}
          <Text style={styles.body}>{mark.body}</Text>
          {mark.detail ? (
            <Text style={styles.body} testID="live-dev-detail">
              {mark.detail}
            </Text>
          ) : null}
        </View>
        <MenuSeparator />
        <MenuItem leading={UPDATES_ICON} onSelect={onOpenUpdates} testID="live-dev-open-updates">
          Updates & Maintenance
        </MenuItem>
        <MenuItem
          leading={TYPE_ICON}
          trailing={LAB_VALUE}
          onSelect={onOpenInstallationType}
          testID="live-dev-open-type"
        >
          Installation type
        </MenuItem>
      </SidebarPopoverSurface>
    </SidebarPopoverRoot>
  );
}

function LiveDevIdentityTrigger({
  name,
  versionText,
  mark,
  style,
  nameStyle,
  versionStyle,
  onLayout,
  testID,
  open,
  onOpenChange,
}: LiveDevIdentityProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { anchorTo } = useSidebarPopoverAnchor("LiveDevIdentity");
  const accessibilityState = useMemo(() => ({ expanded: open }), [open]);
  const hairline = useIsHairlineAffordance();
  const triggerStyle = useCallback(
    (state: PressableStateCallbackType) => [
      style({ ...state, pressed: state.pressed || open }),
      hairline && styles.framed,
    ],
    [hairline, open, style],
  );
  const toggle = useCallback(() => onOpenChange(!open), [onOpenChange, open]);
  return (
    <PressHighlight
      ref={anchorTo}
      onPress={toggle}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${versionText}. ${mark.title}. Show installation options`}
      accessibilityState={accessibilityState}
      style={triggerStyle}
      onLayout={onLayout}
      testID={testID}
    >
      <View style={styles.nameRow}>
        <Text style={[nameStyle, styles.name]} numberOfLines={1} testID="sidebar-installation-name">
          {name}
        </Text>
        <LiveDevGlyph mark={mark} />
      </View>
      <Text style={versionStyle} numberOfLines={1}>
        {versionText}
      </Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minWidth: 0,
  },
  name: { flexShrink: 1 },
  framed: { borderWidth: theme.borderWidth[1], borderColor: theme.colors.border },
  panel: { padding: theme.spacing[3], gap: theme.spacing[2] },
  heading: { flexDirection: "row", alignItems: "flex-start", gap: theme.spacing[2] },
  headingText: { flex: 1, minWidth: 0 },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  body: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));

// A component, so that its style is read when it is drawn and not while the file loads.
function LabValue() {
  return <Text style={styles.meta}>Lab</Text>;
}

const LAB_VALUE = <LabValue />;
