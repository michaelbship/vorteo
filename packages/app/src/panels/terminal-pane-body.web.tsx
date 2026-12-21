import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { lazyPanelBody } from "@/panels/lazy-body";
import type { Theme } from "@/styles/theme";

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const mutedSpinnerColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

// xterm and the terminal runtime load the first time a terminal opens, not at startup.
export const TerminalPane = lazyPanelBody({
  load: () => import("@/components/terminal-pane").then((module) => module.TerminalPane),
  fallback: <TerminalPaneLoading />,
});

function TerminalPaneLoading() {
  return (
    <View style={styles.loading} testID="terminal-pane-loading">
      <ThemedLoadingSpinner size="small" uniProps={mutedSpinnerColor} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  loading: {
    flex: 1,
    minHeight: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface0,
  },
}));
