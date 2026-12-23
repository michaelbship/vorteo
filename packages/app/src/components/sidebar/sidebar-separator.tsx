import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { createContext, useContext, type ReactNode } from "react";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";

export const SidebarInsetContext = createContext(0);

/**
 * Horizontal divider lines are omitted in the sidebar; scroll edge fade gradients denote
 * overflowing content between sections.
 */
export function SidebarSeparator(_props: { testID?: string; edge?: "top" | "bottom" } = {}): null {
  return null;
}

/**
 * Section boundary slot for sidebar global cards. Draws no visible horizontal rule—scroll fade
 * gradients indicate scrolling boundaries—while still hosting an invisible drag-resize grip when
 * `children` is supplied.
 */
export function SidebarSectionRule({
  testID,
  lineHidden: _lineHidden = true,
  children,
}: {
  testID?: string;
  /** Retained for caller compatibility; horizontal rules are never drawn in the sidebar. */
  lineHidden?: boolean;
  children?: ReactNode;
}) {
  const inset = useContext(SidebarInsetContext);
  if (!children) return null;
  return (
    <View
      style={[ruleStyles.row, inlineUnistylesStyle({ marginHorizontal: -inset })]}
      testID={testID}
    >
      {children}
    </View>
  );
}

const ruleStyles = StyleSheet.create((theme) => ({
  // Hosts an invisible resize grip overlay without drawing a horizontal line or shifting layout.
  row: { height: theme.borderWidth[1], flexShrink: 0, zIndex: 1 },
}));
