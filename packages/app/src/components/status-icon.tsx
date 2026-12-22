import { useMemo, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { cornerStateMark, type SidebarStatusKeyState } from "@/utils/sidebar-agent-state";
import type { SurfaceBackdrop } from "@/styles/surface-backdrop";
import { StatusMark } from "@/components/status-mark";
import { getStatusRingOffset } from "@/components/status-ring/geometry";
import { STATUS_INDICATOR_DOT_SIZE } from "@/utils/status-indicator-geometry";

interface StatusIconProps {
  children: ReactNode;
  statusBucket: SidebarStatusKeyState | null;
  size?: number;
  backdrop: SurfaceBackdrop;
}
const DEFAULT_STATUS_DOT_OFFSET = -2;
const STATUS_ALERT_OFFSET = -3;

/**
 * An icon carrying its agent's status mark on its bottom-right corner: thread tabs, the tab
 * switcher, the command palette, sub-agent rows. The mark is the shared one for the state (see
 * `cornerStateMark`); this only anchors it to the corner.
 */
export function StatusIcon({
  children,
  statusBucket,
  size = 14,
  backdrop,
}: StatusIconProps): ReactElement {
  const mark = cornerStateMark(statusBucket);
  const agentIconWrapperStyle = useMemo(
    () => [styles.agentIconWrapper, { width: size, height: size }],
    [size],
  );
  let anchor = styles.glyphAnchor;
  if (mark?.shape === "ring") anchor = styles.ringAnchor;
  else if (mark?.shape === "dot") anchor = styles.dotAnchor;

  return (
    <View style={agentIconWrapperStyle}>
      {children}
      {mark && statusBucket ? (
        <View
          style={anchor}
          accessibilityRole={mark.live ? "progressbar" : undefined}
          accessibilityLabel={mark.live ? "Agent running" : undefined}
        >
          <StatusMark state={statusBucket} surface={backdrop} halo />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  agentIconWrapper: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  dotAnchor: {
    position: "absolute",
    right: DEFAULT_STATUS_DOT_OFFSET,
    bottom: DEFAULT_STATUS_DOT_OFFSET,
  },
  ringAnchor: {
    position: "absolute",
    right: getStatusRingOffset(DEFAULT_STATUS_DOT_OFFSET, STATUS_INDICATOR_DOT_SIZE),
    bottom: getStatusRingOffset(DEFAULT_STATUS_DOT_OFFSET, STATUS_INDICATOR_DOT_SIZE),
  },
  glyphAnchor: {
    position: "absolute",
    right: STATUS_ALERT_OFFSET,
    bottom: STATUS_ALERT_OFFSET,
  },
});
