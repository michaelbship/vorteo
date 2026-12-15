import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

interface BulletListProps {
  /** Names the group, as a section label above its points. */
  label?: string;
  children: ReactNode;
  testID?: string;
}

/**
 * A short group of points to take in at a glance, under an optional label. A point that
 * qualifies the one above it is a `nested` bullet; there is one level of nesting.
 */
export function BulletList({ label, children, testID }: BulletListProps) {
  return (
    <View style={styles.group} testID={testID}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <View style={styles.list} role="list">
        {children}
      </View>
    </View>
  );
}

interface BulletProps {
  children: ReactNode;
  /** Sits one rail in, under the bullet it qualifies. */
  nested?: boolean;
  testID?: string;
}

export function Bullet({ children, nested = false, testID }: BulletProps) {
  return (
    <View style={nested ? styles.nestedRow : styles.row} role="listitem" testID={testID}>
      <Text style={styles.marker}>{nested ? "–" : "•"}</Text>
      <Text style={styles.text}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  group: { gap: theme.spacing[1.5] },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  list: { gap: theme.spacing[1] },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[1.5],
    paddingLeft: theme.spacing[1],
  },
  // The nested marker starts on the rail of the text above it.
  nestedRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[1.5],
    paddingLeft: theme.spacing[4],
  },
  marker: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 0,
  },
  text: { flex: 1, color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
