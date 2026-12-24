import { useCallback } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import {
  useFolderSidebarRequest,
  useFolderTidyNoticeState,
  useTidyNoticeDismissal,
} from "@/folders-view/list/folder-requests";
import { TIDY_WAITS_FOR } from "@/folders-view/list/words";
import { TIDY_NOT_NOW, TIDY_NOW, TIDY_NOTICE_MANY, TIDY_NOTICE_ONE, TIDY_TITLE } from "./words";

interface TidyNoticeProps {
  count: number;
  onTidy: () => void;
  onDismiss: () => void;
}

/**
 * Sidebar maintenance notice for folding single-thread folders, matching the layout and button
 * styling of model release and harness upgrade prompts in the bottom maintenance footer.
 */
export function TidyNotice({ count, onTidy, onDismiss }: TidyNoticeProps) {
  if (count <= 0) return null;

  const hint = count === 1 ? TIDY_NOTICE_ONE : TIDY_NOTICE_MANY.replace("{count}", String(count));

  return (
    <View style={styles.notice} testID="folder-tidy-notice">
      <View>
        <Text style={settingsStyles.rowTitle} numberOfLines={2}>
          {TIDY_TITLE}
        </Text>
        <Text style={settingsStyles.rowHint} numberOfLines={2}>
          {hint}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button size="sm" variant="outline" onPress={onTidy}>
          {TIDY_NOW}
        </Button>
        <Button size="sm" variant="ghost" onPress={onDismiss}>
          {TIDY_NOT_NOW}
        </Button>
      </View>
    </View>
  );
}

/** Renders the active folder sidebar's tidy prompt in the bottom sidebar maintenance section. */
export function FolderTidyMaintenanceNotice() {
  const count = useFolderTidyNoticeState((state) => state.count);
  const waitsFor = useFolderTidyNoticeState((state) => state.waitsFor);
  const openRequest = useFolderSidebarRequest((state) => state.open);
  const dismiss = useTidyNoticeDismissal((state) => state.dismiss);
  const handleTidy = useCallback(() => openRequest({ kind: "tidy" }), [openRequest]);

  if (count > 0) {
    return <TidyNotice count={count} onTidy={handleTidy} onDismiss={dismiss} />;
  }
  if (waitsFor !== null) {
    return (
      <View style={styles.notice} role="status" testID="folder-sidebar-tidy-waits">
        <View>
          <Text style={settingsStyles.rowTitle} numberOfLines={2}>
            {TIDY_TITLE}
          </Text>
          <Text style={settingsStyles.rowHint} numberOfLines={2}>
            {TIDY_WAITS_FOR.replace("{names}", waitsFor.join(", "))}
          </Text>
        </View>
      </View>
    );
  }
  return null;
}

const styles = StyleSheet.create((theme) => ({
  notice: {
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  actions: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
}));
