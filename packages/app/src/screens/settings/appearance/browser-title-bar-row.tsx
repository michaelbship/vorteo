import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  useBrowserTitleBarState,
  type BrowserTitleBarState,
} from "@/desktop/window-controls-overlay";
import { settingsStyles } from "@/styles/settings";

type ShownKind = Exclude<BrowserTitleBarState["kind"], "native-app">;

const HINT_KEYS: Record<ShownKind, string> = {
  hidden: "settings.appearance.layout.browserTitleBarHiddenHint",
  fullscreen: "settings.appearance.layout.browserTitleBarFullscreenHint",
  shown: "settings.appearance.layout.browserTitleBarShownHint",
  "minimal-ui": "settings.appearance.layout.browserTitleBarMinimalHint",
  "browser-tab": "settings.appearance.layout.browserTitleBarTabHint",
  unsupported: "settings.appearance.layout.browserTitleBarUnsupportedHint",
  "desktop-app": "settings.appearance.layout.browserTitleBarDesktopAppHint",
};

const STATUS_KEYS: Record<ShownKind, string> = {
  hidden: "settings.appearance.layout.browserTitleBarHidden",
  fullscreen: "settings.appearance.layout.browserTitleBarFullscreen",
  shown: "settings.appearance.layout.browserTitleBarShown",
  "minimal-ui": "settings.appearance.layout.browserTitleBarMinimal",
  "browser-tab": "settings.appearance.layout.browserTitleBarTab",
  unsupported: "settings.appearance.layout.browserTitleBarUnsupported",
  "desktop-app": "settings.appearance.layout.browserTitleBarDesktopApp",
};

/**
 * The browser owns the switch, so this row reports the title bar and says where its button is.
 * A toggle here could not change it.
 */
export function BrowserTitleBarRow() {
  const { t } = useTranslation();
  const { kind } = useBrowserTitleBarState();
  if (kind === "native-app") return null;
  return (
    <View style={settingsStyles.row} testID="browser-title-bar-setting">
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>
          {t("settings.appearance.layout.browserTitleBar")}
        </Text>
        <Text style={settingsStyles.rowHint}>{t(HINT_KEYS[kind])}</Text>
      </View>
      <Text style={styles.status} testID={`browser-title-bar-${kind}`}>
        {t(STATUS_KEYS[kind])}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  status: {
    maxWidth: "45%",
    textAlign: "right",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
