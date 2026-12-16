import { useCallback, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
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
  const anchorRef = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const openMenu = useCallback(() => setOpen(true), []);
  const select = useCallback(
    (value: string) => {
      setOpen(false);
      onChange(value === "enabled");
    },
    [onChange],
  );
  return (
    <View style={[settingsStyles.card, styles.card]} testID="preset-browser-access-card">
      <View style={styles.text}>
        <Text style={styles.title}>Browser access</Text>
        <Text style={styles.description}>
          Lets this thread use the provider&apos;s browser integration
        </Text>
      </View>
      <View ref={anchorRef} collapsable={false}>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onPress={openMenu}
          accessibilityLabel={`Browser access: ${enabled ? "on" : "off"}`}
          testID="preset-browser-access"
        >
          {enabled ? "On" : "Off"}
        </Button>
      </View>
      <Combobox
        options={browserOptions}
        value={enabled ? "enabled" : "disabled"}
        onSelect={select}
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        desktopPlacement="top-start"
        desktopMinWidth={280}
        searchable={false}
        header={browserHeader}
      />
    </View>
  );
}

const browserHeader = { title: "Browser access" };
const browserOptions: ComboboxOption[] = [
  {
    id: "enabled",
    label: "On",
    description: "Allow this thread to use the provider's browser integration.",
  },
  {
    id: "disabled",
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
}));
