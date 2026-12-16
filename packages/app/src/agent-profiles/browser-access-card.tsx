import { useCallback } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";

/**
 * Browser access for the open thread, at the foot of the Profile column. It only records the
 * owner's choice: nothing changes on the thread until Apply, like every other choice in the
 * panel. The setting is per thread and is never saved as a provider default.
 */
export function BrowserAccessCard({
  enabled,
  disabled,
  onChange,
}: {
  enabled: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const select = useCallback((value: boolean) => onChange(value), [onChange]);
  return (
    <View style={[settingsStyles.card, styles.card]} testID="preset-browser-access-card">
      <View style={styles.text}>
        <Text style={styles.title}>Browser access</Text>
        <Text style={styles.description}>
          Lets this thread use the provider&apos;s browser integration
        </Text>
      </View>
      <View style={styles.select}>
        <SelectField
          field={false}
          size="sm"
          label="Browser access"
          accessibilityLabel={`Browser access: ${enabled ? "on" : "off"}`}
          value={enabled}
          selectedDisplay={enabled ? onDisplay : offDisplay}
          options={browserOptions}
          onChange={select}
          placeholder="Off"
          emptyText=""
          disabled={disabled}
          desktopPlacement="top-start"
          triggerTestID="preset-browser-access"
        />
      </View>
    </View>
  );
}

const onDisplay = { label: "On" };
const offDisplay = { label: "Off" };
const browserOptions: SelectFieldOption<boolean>[] = [
  {
    id: "enabled",
    value: true,
    label: "On",
    description: "Allow this thread to use the provider's browser integration.",
  },
  {
    id: "disabled",
    value: false,
    label: "Off",
    description: "Keep the provider's browser integration off for this thread.",
  },
];

const styles = StyleSheet.create((theme) => ({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  text: { flex: 1, minWidth: 0, gap: theme.spacing[1] },
  title: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  description: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  select: { width: 112, flexShrink: 0 },
}));
