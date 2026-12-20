import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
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
 * device, and the group's Reset returns it to not set.
 */
function LayoutSettingRow<K extends LayoutSettingKey>({ settingKey }: { settingKey: K }) {
  const { t } = useTranslation();
  const { updateSettings } = useAppSettings();
  const resolved = useResolvedLayoutSetting(settingKey);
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
  return (
    <SettingsRow label={label} hint={hint} testID={`layout-setting-${settingKey}`}>
      <SegmentedControl
        options={options}
        value={resolved.value}
        onValueChange={handleChange}
        accessibilityLabel={label}
      />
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
