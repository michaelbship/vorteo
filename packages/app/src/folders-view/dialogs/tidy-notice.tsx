import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { TIDY_NOT_NOW, TIDY_NOW, TIDY_NOTICE_MANY, TIDY_NOTICE_ONE } from "./words";

interface TidyNoticeProps {
  count: number;
  onTidy: () => void;
  onDismiss: () => void;
}

export function TidyNotice({ count, onTidy, onDismiss }: TidyNoticeProps) {
  if (count === 0) return null;

  return (
    <View style={styles.notice}>
      <Text style={styles.message}>
        {count === 1 ? TIDY_NOTICE_ONE : TIDY_NOTICE_MANY.replace("{count}", String(count))}
      </Text>
      <Button variant="secondary" size="sm" onPress={onTidy}>
        {TIDY_NOW}
      </Button>
      <Button variant="ghost" size="sm" onPress={onDismiss}>
        {TIDY_NOT_NOW}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  message: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    flexShrink: 1,
  },
}));
