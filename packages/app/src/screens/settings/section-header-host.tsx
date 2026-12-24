import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { isWeb } from "@/constants/platform";

/**
 * The space beside a settings section's title (such as "Accounts"), where a pane of that section
 * may place its info tip and page actions. Null where the layout has no such space.
 */
export const SettingsSectionHeaderHost = createContext<View | null>(null);

/**
 * Shows a pane's page actions on its section's title row. Without a title row to join (native,
 * or a pane rendered on its own) they stay in line, in a row of their own.
 */
export function SettingsSectionHeaderActions({
  children,
  inlineStyle,
}: {
  children: ReactNode;
  inlineStyle?: StyleProp<ViewStyle>;
}) {
  const host = useContext(SettingsSectionHeaderHost);
  if (isWeb && host) return createPortal(children, host as unknown as Element);
  return <View style={inlineStyle}>{children}</View>;
}
