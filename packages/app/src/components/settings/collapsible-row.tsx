import { Children, isValidElement, useCallback, useState, type ReactNode } from "react";
import { View } from "react-native";

import { settingsStyles } from "@/styles/settings";
import { NestedSettingsRows } from "./row-density";
import { SettingsDisclosure } from "./disclosure";

interface SettingsCollapsibleRowProps {
  label: string;
  /** A short status shown before the chevron, so the row says something while collapsed. */
  summary?: string;
  hint?: string;
  defaultExpanded?: boolean;
  testID?: string;
  /** The rows revealed underneath, separated like the rows of a `SettingsCard` and laid out as nested rows. */
  children: ReactNode;
}

/** An independently expandable group of nested settings rows. */
export function SettingsCollapsibleRow({
  label,
  summary,
  hint,
  defaultExpanded = false,
  testID,
  children,
}: SettingsCollapsibleRowProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const toggle = useCallback(() => setExpanded((value) => !value), []);
  return (
    <View testID={testID}>
      <SettingsDisclosure
        label={label}
        summary={[summary, hint].filter(Boolean).join(" · ")}
        expanded={expanded}
        onToggle={toggle}
        testID={testID ? `${testID}-toggle` : undefined}
      >
        <NestedSettingsRows>
          {Children.toArray(children).map((child, index) => (
            <View key={isValidElement(child) ? child.key : index} style={settingsStyles.rowBorder}>
              {child}
            </View>
          ))}
        </NestedSettingsRows>
      </SettingsDisclosure>
    </View>
  );
}
