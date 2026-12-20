import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { SettingsRow } from "@/components/settings";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { useAppSettings } from "@/hooks/use-settings";
import {
  LAYOUT_SETTINGS,
  LAYOUT_SETTING_KEYS,
  type LayoutSettingKey,
  type LayoutSettingWord,
} from "@/layout-settings/registry";
import { useResolvedLayoutSetting } from "@/layout-settings/use-layout-setting";
import { settingsStyles } from "@/styles/settings";

/**
 * One layout setting. The control shows the value in use. Picking a value stores it for this
 * device. The row's Reset returns that one setting to not set.
 */
function LayoutSettingRow<K extends LayoutSettingKey>({ settingKey }: { settingKey: K }) {
  const { t } = useTranslation();
  const { updateSettings } = useAppSettings();
  const resolved = useResolvedLayoutSetting(settingKey);
  const [resetStatus, setResetStatus] = useState<"idle" | "saving" | "failed">("idle");
  const hasOverride = resolved.source === "device";
  const label = t(`settings.appearance.layoutSettings.${settingKey}.label`);
  const hint = t(`settings.appearance.layoutSettings.${settingKey}.hint`);
  const options = useMemo<SegmentedControlOption<LayoutSettingWord<K>>[]>(
    () =>
      (LAYOUT_SETTINGS[settingKey] as readonly LayoutSettingWord<K>[]).map((word) => ({
        value: word,
        label: t(`settings.appearance.layoutSettings.${settingKey}.${word}`),
        testID: `layout-setting-${settingKey}-${word}`,
      })),
    [settingKey, t],
  );
  const handleChange = useCallback(
    (word: LayoutSettingWord<K>) => void updateSettings({ [settingKey]: word }),
    [settingKey, updateSettings],
  );
  const handleReset = useCallback(async () => {
    if (!hasOverride || resetStatus === "saving") return;
    setResetStatus("saving");
    try {
      await updateSettings({ [settingKey]: null });
      setResetStatus("idle");
    } catch {
      setResetStatus("failed");
    }
  }, [hasOverride, resetStatus, settingKey, updateSettings]);
  return (
    <SettingsRow
      label={label}
      hint={hint}
      error={
        resetStatus === "failed" ? t("settings.appearance.layoutSettings.resetFailed") : undefined
      }
      testID={`layout-setting-${settingKey}`}
    >
      <View style={styles.controls}>
        <SegmentedControl
          options={options}
          value={resolved.value}
          onValueChange={handleChange}
          accessibilityLabel={label}
        />
        <Button
          variant="ghost"
          size="sm"
          disabled={!hasOverride}
          focusableWhenDisabled
          loading={resetStatus === "saving"}
          onPress={handleReset}
          accessibilityLabel={t("settings.appearance.layoutSettings.resetSetting", { label })}
          testID={`layout-setting-${settingKey}-reset`}
        >
          {t("settings.appearance.layout.reset")}
        </Button>
      </View>
    </SettingsRow>
  );
}

/** The layout settings' rows for the Appearance screen's Layout group. */
export function LayoutSettingRows() {
  return (
    <>
      {LAYOUT_SETTING_KEYS.map((key) => (
        <View key={key} style={settingsStyles.rowBorder}>
          <LayoutSettingRow settingKey={key} />
        </View>
      ))}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  controls: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));
