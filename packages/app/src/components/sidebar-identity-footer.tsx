import { useCallback, useContext, useMemo, useState } from "react";
import { MarkHint } from "@/components/ui/mark-hint";
import { CHECK_FOR_UPDATES_EXPLANATION } from "@/components/sidebar/explanations";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Text,
  View,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { router } from "expo-router";
import { StyleSheet } from "react-native-unistyles";
import { hoverStyle } from "@/styles/hover";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { formatVersionWithPrefix } from "@/desktop/updates/desktop-updates";
import { useFooterLeadingRule } from "@/components/sidebar/footer-rules";
import { SidebarInsetContext, SidebarSectionRule } from "@/components/sidebar/sidebar-separator";
import { LiveDevIdentity } from "@/components/sidebar/live-dev-identity";
import { useLiveDevMark } from "@/execution-installation/use-live-dev-mark";
import { useInstallationName } from "@/execution-installation/installation-name";
import { resolveAppVersion } from "@/utils/app-version";
import { formatLiveVersionSuffix } from "@/utils/live-revision";
import { useQueryClient } from "@tanstack/react-query";
import { buildSettingsSectionRoute } from "@/utils/host-routes";
import { triggerVortonUpdateCheck } from "@/vorton-updates/use-update";
import { useThemeDimension } from "@/appearance/shape";
import { SidebarFooterQuota } from "@/provider-usage/footer-quota";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useVortonTouch } from "@/vorton-touch";

/**
 * On a phone the sidebar fills the screen, so this last row sits in the display's rounded bottom
 * corners, which safe-area insets do not describe. Inset both ends by roughly the corner's reach.
 */
const SCREEN_CORNER_ALLOWANCE = 20;

/**
 * The same compact row closes the main and settings sidebars. On the left, one block names the
 * installation over its version and opens Maintenance, where update status lives. In Live dev it
 * also carries the Live dev mark and opens the panel that belongs to it. On the right,
 * the quota timelines open every account's quotas.
 */
export function SidebarIdentityFooter({
  onBeforeNavigate,
  onOpenUpdates,
  versionTestID = "sidebar-version",
}: {
  /** Closes the phone's sidebar before Settings opens. */
  onBeforeNavigate?: () => void;
  /** Settings selects its own section; elsewhere the footer navigates there. */
  onOpenUpdates?: () => void;
  versionTestID?: string;
}) {
  const name = useInstallationName();
  const insets = useSafeAreaInsets();
  const compact = useIsCompactFormFactor();
  const touch = useVortonTouch();
  const cornerInset = compact && touch;
  // The card's padding already holds the highlights off its bottom and side edges by the sidebar
  // inset. Adding the same inset above and trimming both buttons by it keeps the row the same
  // total height while giving the hover pills symmetric top, bottom and side margins.
  const sidebarInset = useContext(SidebarInsetContext);
  const sidebarControlHeight = useThemeDimension("sidebarControlHeight");
  const controlMinHeight = sidebarControlHeight - sidebarInset;
  // A margin rather than padding, so the measured row width (and the quota chart) shrinks too.
  const footerStyle = useMemo(
    () => [
      styles.footer,
      inlineUnistylesStyle({ paddingTop: sidebarInset }),
      cornerInset && {
        marginLeft: insets.left + SCREEN_CORNER_ALLOWANCE,
        marginRight: insets.right + SCREEN_CORNER_ALLOWANCE,
      },
    ],
    [cornerInset, insets.left, insets.right, sidebarInset],
  );
  const identityHeightStyle = useMemo(
    () => inlineUnistylesStyle({ minHeight: controlMinHeight }),
    [controlMinHeight],
  );
  const identityStyle = useCallback(
    ({ pressed }: PressableStateCallbackType) => [
      styles.identity,
      identityHeightStyle,
      styles.identityHoverable,
      pressed && styles.identityHovered,
    ],
    [identityHeightStyle],
  );
  const rule = useFooterLeadingRule("identity");
  const queryClient = useQueryClient();
  const appVersion = resolveAppVersion();
  // In Live dev, committed work since the running version's release shows as `+N`.
  const versionText = `${formatVersionWithPrefix(
    appVersion,
  )}${formatLiveVersionSuffix(appVersion)}`;
  const [rowWidth, setRowWidth] = useState(0);
  const [identityWidth, setIdentityWidth] = useState(0);
  const measureRow = useCallback((event: LayoutChangeEvent) => {
    setRowWidth(Math.floor(event.nativeEvent.layout.width));
  }, []);
  // The block never shrinks, so its width only changes with its text, not while dragging.
  const measureIdentity = useCallback((event: LayoutChangeEvent) => {
    setIdentityWidth(Math.ceil(event.nativeEvent.layout.width));
  }, []);
  const openUpdates = useCallback(() => {
    if (onOpenUpdates) {
      onOpenUpdates();
      return;
    }
    onBeforeNavigate?.();
    triggerVortonUpdateCheck(queryClient);
    router.push(buildSettingsSectionRoute("maintenance"));
  }, [onBeforeNavigate, onOpenUpdates, queryClient]);
  const openInstallationType = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildSettingsSectionRoute("general"));
  }, [onBeforeNavigate]);
  return (
    <>
      {rule ? <SidebarSectionRule /> : null}
      <View style={footerStyle} onLayout={measureRow} testID="sidebar-identity-footer">
        <FooterIdentity
          name={name}
          versionText={versionText}
          style={identityStyle}
          onLayout={measureIdentity}
          onOpenUpdates={openUpdates}
          onOpenInstallationType={openInstallationType}
          testID={versionTestID}
        />
        <SidebarFooterQuota
          rowWidth={rowWidth}
          identityWidth={identityWidth}
          controlHeight={controlMinHeight}
        />
      </View>
    </>
  );
}

interface FooterIdentityProps {
  name: string;
  versionText: string;
  style: (state: PressableStateCallbackType) => StyleProp<ViewStyle>;
  onLayout: (event: LayoutChangeEvent) => void;
  onOpenUpdates: () => void;
  onOpenInstallationType: () => void;
  testID: string;
}

/** Its own component, so a change in Live dev does not redraw the quota beside it. */
function FooterIdentity(props: FooterIdentityProps) {
  const { name, versionText, style, onLayout, onOpenUpdates, testID } = props;
  const mark = useLiveDevMark();
  if (mark) {
    return (
      <LiveDevIdentity
        {...props}
        mark={mark}
        nameStyle={styles.name}
        versionStyle={styles.version}
      />
    );
  }
  return (
    <MarkHint {...CHECK_FOR_UPDATES_EXPLANATION}>
      <PressHighlight
        onPress={onOpenUpdates}
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${versionText}. Check for updates`}
        style={style}
        onLayout={onLayout}
        testID={testID}
      >
        <Text style={styles.name} numberOfLines={1} testID="sidebar-installation-name">
          {name}
        </Text>
        <Text style={styles.version} numberOfLines={1}>
          {versionText}
        </Text>
      </PressHighlight>
    </MarkHint>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[1],
    // Like the toolbar above, the buttons reach the card's inner edge so their highlights nest
    // just inside its border; the text keeps its distance through the buttons' own padding.
    // The top padding is the sidebar inset, set inline.
    paddingHorizontal: 0,
    paddingBottom: 0,
  },
  // Ghost-button chrome around a two-line block, with the toolbar buttons' radius.
  identity: {
    flexShrink: 0,
    maxWidth: "48%",
    justifyContent: "center",
    borderRadius: theme.shape.controlRadius,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: 2,
  },
  identityHovered: { backgroundColor: theme.colors.surfaceSidebarHover },
  identityHoverable: hoverStyle({
    backgroundColor: theme.colors.surfaceSidebarHover,
  }),
  name: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  version: {
    fontSize: theme.fontSize.sm - 1,
    color: theme.colors.foregroundExtraMuted,
  },
}));
