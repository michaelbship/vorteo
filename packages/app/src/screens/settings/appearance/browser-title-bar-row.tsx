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
  shown: "settings.appearance.layout.browserTitleBarShownHint",
  "browser-tab": "settings.appearance.layout.browserTitleBarTabHint",
  unsupported: "settings.appearance.layout.browserTitleBarUnsupportedHint",
  "desktop-app": "settings.appearance.layout.browserTitleBarDesktopAppHint",
};

function statusKey(kind: ShownKind): string {
  if (kind === "hidden") return "settings.appearance.layout.browserTitleBarHidden";
  if (kind === "shown") return "settings.appearance.layout.browserTitleBarShown";
  return "settings.appearance.layout.browserTitleBarUnavailable";
}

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
        {t(statusKey(kind))}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  status: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
